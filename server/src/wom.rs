use crate::error::ApiError;
use crate::models::{
    BossKcDatapoint, MemberBossKcData, WomBossGainEntry, WomPlayerGains, WomSkillGainEntry,
    SHARED_MEMBER,
};
use arc_swap::{ArcSwap, ArcSwapAny};
use chrono::{DateTime, Utc};
use deadpool_postgres::Pool;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::LazyLock;
use std::time::Duration;
use tokio::{task, time};

const WOM_BASE_URL: &str = "https://api.wiseoldman.net/v2";
const WOM_PERIODS: [&str; 4] = ["day", "week", "month", "year"];
// Spacing between WOM calls during a refresh so a full 5-member x 4-period
// cycle stays comfortably under WOM's 20 req/60s unauthenticated limit.
const WOM_CALL_SPACING_MS: u64 = 500;

// WOM's Boss metric enum (https://docs.wiseoldman.net/api/global-type-definitions).
// Used to validate the `boss` query param before it goes into a WOM URL.
pub const WOM_BOSS_METRICS: [&str; 71] = [
    "abyssal_sire",
    "alchemical_hydra",
    "amoxliatl",
    "araxxor",
    "artio",
    "barrows_chests",
    "brutus",
    "bryophyta",
    "callisto",
    "calvarion",
    "cerberus",
    "chambers_of_xeric",
    "chambers_of_xeric_challenge_mode",
    "chaos_elemental",
    "chaos_fanatic",
    "commander_zilyana",
    "corporeal_beast",
    "crazy_archaeologist",
    "dagannoth_prime",
    "dagannoth_rex",
    "dagannoth_supreme",
    "deranged_archaeologist",
    "doom_of_mokhaiotl",
    "duke_sucellus",
    "general_graardor",
    "giant_mole",
    "grotesque_guardians",
    "hespori",
    "kalphite_queen",
    "king_black_dragon",
    "kraken",
    "kreearra",
    "kril_tsutsaroth",
    "lunar_chests",
    "mad_angel",
    "maggot_king",
    "mimic",
    "nex",
    "nightmare",
    "phosanis_nightmare",
    "obor",
    "phantom_muspah",
    "sarachnis",
    "scorpia",
    "scurrius",
    "shellbane_gryphon",
    "skotizo",
    "sol_heredit",
    "spindel",
    "tempoross",
    "the_gauntlet",
    "the_corrupted_gauntlet",
    "the_hueycoatl",
    "the_leviathan",
    "the_royal_titans",
    "the_whisperer",
    "theatre_of_blood",
    "theatre_of_blood_hard_mode",
    "thermonuclear_smoke_devil",
    "tombs_of_amascut",
    "tombs_of_amascut_expert",
    "tzkal_zuk",
    "tztok_jad",
    "vardorvis",
    "venenatis",
    "vetion",
    "vorkath",
    "wintertodt",
    "yama",
    "zalcano",
    "zulrah",
];

static WOM_GAINS: LazyLock<ArcSwapAny<Arc<String>>> =
    LazyLock::new(|| ArcSwap::from(Arc::new("{}".to_string())));
static WOM_BOSS_KC: LazyLock<ArcSwapAny<Arc<String>>> =
    LazyLock::new(|| ArcSwap::from(Arc::new("{}".to_string())));

#[derive(Deserialize)]
struct WomGainedResponse {
    data: WomGainedData,
}
#[derive(Deserialize)]
struct WomGainedData {
    skills: HashMap<String, WomSkillGained>,
    #[serde(default)]
    bosses: HashMap<String, WomBossGained>,
}
#[derive(Deserialize)]
struct WomSkillGained {
    experience: WomGainedValue,
}
#[derive(Deserialize)]
struct WomBossGained {
    kills: WomGainedValue,
}
#[derive(Deserialize)]
struct WomGainedValue {
    gained: i64,
}

// Separate from the /gained response above: this is the player details
// endpoint, which reports absolute (not delta) boss kill counts. Needed for
// dry-streak style "how many kills without X" math, which cares about the
// running total rather than gains over a period.
#[derive(Deserialize)]
struct WomPlayerDetailsResponse {
    #[serde(rename = "latestSnapshot")]
    latest_snapshot: WomLatestSnapshot,
}
#[derive(Deserialize)]
struct WomLatestSnapshot {
    data: WomSnapshotData,
}
#[derive(Deserialize)]
struct WomSnapshotData {
    #[serde(default)]
    bosses: HashMap<String, WomBossKc>,
}
#[derive(Deserialize)]
struct WomBossKc {
    kills: i64,
}

fn wom_user_agent() -> String {
    std::env::var("WOM_USER_AGENT").unwrap_or_else(|_| "group-ironmen-tracker".to_string())
}

/// WOM allows 20 requests a minute unauthenticated and 100 with a key, which
/// is the difference between this loop having to ration its calls and not.
/// Optional on purpose -- unset still works, just slower.
fn wom_api_key() -> Option<String> {
    std::env::var("WOM_API_KEY")
        .ok()
        .filter(|key| !key.is_empty())
}

fn display_name(wom_metric_key: &str) -> String {
    wom_metric_key
        .split('_')
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Fetches one player's gains over `period` from WOM's per-player gains
/// endpoint. RSNs only ever contain letters, digits, spaces, hyphens and
/// underscores (enforced by our own `valid_name`), so a plain space->%20
/// replace is sufficient path-encoding here.
async fn fetch_player_gains(rsn: &str, period: &str) -> Result<WomPlayerGains, ApiError> {
    let encoded_rsn = rsn.replace(' ', "%20");
    let url = format!(
        "{}/players/{}/gained?period={}",
        WOM_BASE_URL, encoded_rsn, period
    );
    let user_agent = wom_user_agent();

    let response: WomGainedResponse = task::spawn_blocking(move || {
        let mut request = ureq::get(&url).header("User-Agent", &user_agent);
        if let Some(key) = wom_api_key() {
            request = request.header("x-api-key", &key);
        }
        request
            .call()
            .map_err(ApiError::UreqError)?
            .body_mut()
            .read_json::<WomGainedResponse>()
            .map_err(ApiError::UreqError)
    })
    .await
    .unwrap()?;

    let xp_gained = response
        .data
        .skills
        .get("overall")
        .map(|s| s.experience.gained)
        .unwrap_or(0);

    let top_skill = response
        .data
        .skills
        .iter()
        .filter(|(name, _)| name.as_str() != "overall")
        .max_by_key(|(_, gained)| gained.experience.gained)
        .filter(|(_, gained)| gained.experience.gained > 0);

    let top_boss = response
        .data
        .bosses
        .iter()
        .max_by_key(|(_, gained)| gained.kills.gained)
        .filter(|(_, gained)| gained.kills.gained > 0);

    let mut skills_gained: Vec<WomSkillGainEntry> = response
        .data
        .skills
        .iter()
        .filter(|(name, gained)| name.as_str() != "overall" && gained.experience.gained > 0)
        .map(|(name, gained)| WomSkillGainEntry {
            name: display_name(name),
            xp: gained.experience.gained,
        })
        .collect();
    skills_gained.sort_by_key(|s| std::cmp::Reverse(s.xp));

    let mut bosses_gained: Vec<WomBossGainEntry> = response
        .data
        .bosses
        .iter()
        .filter(|(_, gained)| gained.kills.gained > 0)
        .map(|(name, gained)| WomBossGainEntry {
            name: display_name(name),
            kills: gained.kills.gained,
        })
        .collect();
    bosses_gained.sort_by_key(|b| std::cmp::Reverse(b.kills));

    Ok(WomPlayerGains {
        xp_gained,
        top_skill_name: top_skill.map(|(name, _)| display_name(name)),
        top_skill_xp: top_skill.map(|(_, gained)| gained.experience.gained),
        top_boss_name: top_boss.map(|(name, _)| display_name(name)),
        top_boss_kills: top_boss.map(|(_, gained)| gained.kills.gained),
        skills_gained,
        bosses_gained,
    })
}

// Shared by update_wom_gains and update_wom_boss_kc below -- this is every
// member across every group on this deployment (not scoped to one group),
// since the WOM caches are process-wide and keyed by member_name; endpoints
// that serve a single group filter the cache down by that group's own
// member list before returning it.
async fn get_all_member_names(db_pool: &Pool) -> Result<Vec<String>, ApiError> {
    let client = db_pool.get().await.map_err(ApiError::PoolError)?;
    let stmt = client
        .prepare_cached(
            "SELECT DISTINCT member_name FROM groupironman.members WHERE member_name != $1",
        )
        .await?;
    let rows = client.query(&stmt, &[&SHARED_MEMBER]).await?;
    Ok(rows
        .into_iter()
        .map(|row| row.try_get(0))
        .collect::<Result<_, _>>()?)
}

/// Asks WOM to re-check a player against the hiscores, which is the same
/// thing its website's "update" button does.
///
/// Without this nothing ever causes WOM to take a snapshot, so the data is
/// only as fresh as whatever else happens to update that player -- and a
/// member whose own WOM sync is not running simply stops accumulating
/// snapshots. `gained?period=day` then has no baseline inside the window and
/// silently returns zero, which the daily recap reported as "quiet day" for a
/// member who had actually earned 1.29M xp.
async fn request_player_update(rsn: &str) -> Result<(), ApiError> {
    let encoded_rsn = rsn.replace(' ', "%20");
    let url = format!("{}/players/{}", WOM_BASE_URL, encoded_rsn);
    let user_agent = wom_user_agent();

    task::spawn_blocking(move || {
        let mut request = ureq::post(&url).header("User-Agent", &user_agent);
        if let Some(key) = wom_api_key() {
            request = request.header("x-api-key", &key);
        }
        request
            .send_empty()
            .map(|_| ())
            .map_err(ApiError::UreqError)
    })
    .await
    .unwrap()
}

/// Fetches one player's absolute (not gained) boss kill counts, via the WOM
/// player-details endpoint -- the /gained endpoint above only ever exposes
/// deltas, never the running total, so dry-streak math needs this instead.
async fn fetch_player_boss_kc(rsn: &str) -> Result<HashMap<String, i64>, ApiError> {
    let encoded_rsn = rsn.replace(' ', "%20");
    let url = format!("{}/players/{}", WOM_BASE_URL, encoded_rsn);
    let user_agent = wom_user_agent();

    let response: WomPlayerDetailsResponse = task::spawn_blocking(move || {
        let mut request = ureq::get(&url).header("User-Agent", &user_agent);
        if let Some(key) = wom_api_key() {
            request = request.header("x-api-key", &key);
        }
        request
            .call()
            .map_err(ApiError::UreqError)?
            .body_mut()
            .read_json::<WomPlayerDetailsResponse>()
            .map_err(ApiError::UreqError)
    })
    .await
    .unwrap()?;

    // -1 means WOM has no data for that boss on this player (never ranked on
    // the hiscores for it), which is meaningfully different from 0 kills.
    Ok(response
        .latest_snapshot
        .data
        .bosses
        .into_iter()
        .filter(|(_, kc)| kc.kills >= 0)
        .map(|(name, kc)| (name, kc.kills))
        .collect())
}

pub async fn update_wom_boss_kc(db_pool: &Pool) -> Result<(), ApiError> {
    let member_names = get_all_member_names(db_pool).await?;

    // Start from what we already have rather than an empty map. WOM answers
    // 429 often enough that a round where every member fails is routine, and
    // storing the empty result wiped the whole cache -- which left
    // /wom-boss-kc returning {} and /dry-streak answering "never ranked on
    // the hiscores" for everyone, indefinitely, because the cache only
    // refilled on a round where all members happened to succeed.
    //
    // Stale kill counts are worth far more than none here: they move slowly,
    // and dry-streak maths is about order of magnitude.
    let mut all_kc: HashMap<String, HashMap<String, i64>> = get_cached_wom_boss_kc();
    let mut failures = 0;
    for member_name in &member_names {
        match fetch_player_boss_kc(member_name).await {
            Ok(kc) => {
                all_kc.insert(member_name.clone(), kc);
            }
            Err(err) => {
                failures += 1;
                log::error!("Failed to fetch WOM boss KC for '{}': {}", member_name, err);
            }
        }
        time::sleep(Duration::from_millis(WOM_CALL_SPACING_MS)).await;
    }

    // Someone who left the group should eventually drop out, but only when we
    // actually heard back about everyone -- otherwise a bad round prunes
    // members who are merely unreachable.
    if failures == 0 {
        all_kc.retain(|name, _| member_names.contains(name));
    }

    WOM_BOSS_KC.store(Arc::new(serde_json::to_string(&all_kc)?));
    Ok(())
}

pub fn get_cached_wom_boss_kc() -> HashMap<String, HashMap<String, i64>> {
    let raw = WOM_BOSS_KC.load();
    serde_json::from_str(&raw).unwrap_or_default()
}

#[derive(Deserialize)]
struct WomTimelineDatapoint {
    value: i64,
    date: DateTime<Utc>,
}

/// Fetches one player's full boss KC history for `boss_metric` over `period`,
/// via WOM's snapshot timeline endpoint. WOM already keeps every historical
/// snapshot it's taken of a player, so this reads that directly instead of
/// us maintaining a duplicate time series in our own database.
async fn fetch_player_boss_timeline(
    rsn: &str,
    boss_metric: &str,
    period: &str,
) -> Result<Vec<WomTimelineDatapoint>, ApiError> {
    let encoded_rsn = rsn.replace(' ', "%20");
    let url = format!(
        "{}/players/{}/snapshots/timeline?metric={}&period={}",
        WOM_BASE_URL, encoded_rsn, boss_metric, period
    );
    let user_agent = wom_user_agent();

    task::spawn_blocking(move || {
        let mut request = ureq::get(&url).header("User-Agent", &user_agent);
        if let Some(key) = wom_api_key() {
            request = request.header("x-api-key", &key);
        }
        request
            .call()
            .map_err(ApiError::UreqError)?
            .body_mut()
            .read_json::<Vec<WomTimelineDatapoint>>()
            .map_err(ApiError::UreqError)
    })
    .await
    .unwrap()
}

// ponytail: fetched fresh on every call, no caching -- fine while boss-graph
// views are occasional (each view costs member_count WOM calls, spaced to
// stay under the 20 req/60s limit). If repeated views of the same
// boss+period start adding up, add a short-lived (~60s) ArcSwap cache here
// keyed by (boss_metric, period), same pattern as WOM_BOSS_KC above.
pub async fn fetch_group_boss_timeline(
    member_names: &[String],
    boss_metric: &str,
    period: &str,
) -> Vec<MemberBossKcData> {
    let mut result = Vec::with_capacity(member_names.len());
    for member_name in member_names {
        match fetch_player_boss_timeline(member_name, boss_metric, period).await {
            Ok(points) => {
                result.push(MemberBossKcData {
                    name: member_name.clone(),
                    boss_kc_data: points
                        .into_iter()
                        .map(|p| BossKcDatapoint {
                            time: p.date,
                            kills: p.value,
                        })
                        .collect(),
                });
            }
            Err(err) => {
                log::error!(
                    "Failed to fetch WOM boss timeline for '{}' ({}): {}",
                    member_name,
                    boss_metric,
                    err
                );
            }
        }
        time::sleep(Duration::from_millis(WOM_CALL_SPACING_MS)).await;
    }
    result
}

/// How often each period is actually worth refetching, as a cycle multiple.
///
/// Refreshing all four periods for all five members every ten minutes is 20
/// calls against WOM's 20-per-60s unauthenticated limit -- the gains loop
/// alone spent the entire budget, which is why boss kc ran last and 429'd
/// every single time, leaving /dry-streak permanently empty. A year's gains
/// do not meaningfully change in ten minutes; the day's do.
fn period_cycle_divisor(period: &str) -> u64 {
    match period {
        "day" => 1,
        "week" => 3,
        "month" => 6,
        _ => 12,
    }
}

pub async fn update_wom_gains(db_pool: &Pool, cycle: u64) -> Result<(), ApiError> {
    let member_names = get_all_member_names(db_pool).await?;

    // Start from the cached value so a period we skip this cycle -- or one
    // that 429s -- keeps the data it already had instead of being blanked.
    let mut all_gains: HashMap<String, HashMap<String, WomPlayerGains>> =
        serde_json::from_str(&WOM_GAINS.load()).unwrap_or_default();

    for period in WOM_PERIODS {
        if !cycle.is_multiple_of(period_cycle_divisor(period)) {
            continue;
        }
        let mut period_gains = all_gains.remove(period).unwrap_or_default();
        for member_name in &member_names {
            match fetch_player_gains(member_name, period).await {
                Ok(gains) => {
                    period_gains.insert(member_name.clone(), gains);
                }
                Err(err) => {
                    // Leaves this member's previous figure in place rather
                    // than dropping them from the period.
                    log::error!(
                        "Failed to fetch WOM gains for '{}' ({}): {}",
                        member_name,
                        period,
                        err
                    );
                }
            }
            time::sleep(Duration::from_millis(WOM_CALL_SPACING_MS)).await;
        }
        all_gains.insert(period.to_string(), period_gains);
    }

    WOM_GAINS.store(Arc::new(serde_json::to_string(&all_gains)?));
    Ok(())
}

pub fn start_wom_updater(db_pool: Pool) {
    task::spawn(async move {
        let mut interval = time::interval(Duration::from_secs(600));
        // One player refreshed per cycle rather than all of them at once.
        // WOM allows 20 requests a minute without an API key and this loop
        // already spends ten of them on gains and boss kc; a single extra
        // POST per cycle still cycles the whole group in under an hour,
        // which is ample for a daily recap.
        let mut update_cursor: usize = 0;
        let mut cycle: u64 = 0;

        loop {
            interval.tick().await;
            let cycle_now = cycle;
            cycle = cycle.wrapping_add(1);
            log::info!("Fetching WOM gains (cycle {})", cycle_now);

            match get_all_member_names(&db_pool).await {
                Ok(names) if !names.is_empty() => {
                    let name = &names[update_cursor % names.len()];
                    update_cursor = update_cursor.wrapping_add(1);
                    match request_player_update(name).await {
                        Ok(()) => log::info!("Requested WOM update for '{}'", name),
                        Err(err) => log::warn!("WOM update for '{}' failed: {}", name, err),
                    }
                }
                Ok(_) => {}
                Err(err) => log::error!("Could not list members for WOM update: {}", err),
            }

            if let Err(err) = update_wom_gains(&db_pool, cycle_now).await {
                log::error!("Failed to update WOM gains: {}", err);
            }

            if let Err(err) = update_wom_boss_kc(&db_pool).await {
                log::error!("Failed to update WOM boss KC: {}", err);
            }
        }
    });
}

pub fn get_cached_wom_gains(period: &str) -> HashMap<String, WomPlayerGains> {
    let raw = WOM_GAINS.load();
    let all_gains: HashMap<String, HashMap<String, WomPlayerGains>> =
        serde_json::from_str(&raw).unwrap_or_default();
    all_gains.get(period).cloned().unwrap_or_default()
}
