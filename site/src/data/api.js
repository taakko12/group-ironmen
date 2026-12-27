import { pubsub } from "./pubsub";
import { utility } from "../utility";
import { groupData } from "./group-data";
import { exampleData } from "./example-data";

class Api {
  constructor() {
    this.baseUrl = "/api";
    this.createGroupUrl = `${this.baseUrl}/create-group`;
    this.exampleDataEnabled = false;
    this.enabled = false;
    // bank/potion storage are only ever rendered by the /items page -- /live
    // otherwise sends every member's full bank on every connect (and every
    // reconnect), which was still driving egress well after the polling
    // fixes. Reconnect (see connectLive()) whenever this flips so the heavy
    // snapshot is only pulled while that page is actually open.
    this.heavyDataEnabled = false;
    pubsub.subscribe("route-activated", this.handleRouteActivated.bind(this));
  }

  handleRouteActivated(route) {
    const heavy = route.getAttribute("route-component") === "items-page";
    if (heavy === this.heavyDataEnabled) return;
    this.heavyDataEnabled = heavy;
    if (this.liveSource) this.connectLive();
  }

  get liveUrl() {
    // EventSource can't set custom headers, so the token travels as a query
    // param here instead of the Authorization header every other endpoint uses.
    return `${this.baseUrl}/group/${this.groupName}/live?token=${encodeURIComponent(this.groupToken)}&heavy=${
      this.heavyDataEnabled
    }`;
  }

  get getGroupDataUrl() {
    return `${this.baseUrl}/group/${this.groupName}/get-group-data`;
  }

  get addMemberUrl() {
    return `${this.baseUrl}/group/${this.groupName}/add-group-member`;
  }

  get deleteMemberUrl() {
    return `${this.baseUrl}/group/${this.groupName}/delete-group-member`;
  }

  get renameMemberUrl() {
    return `${this.baseUrl}/group/${this.groupName}/rename-group-member`;
  }

  get memberDiscordIdUrl() {
    return `${this.baseUrl}/group/${this.groupName}/member-discord-id`;
  }

  get memberColorUrl() {
    return `${this.baseUrl}/group/${this.groupName}/member-color`;
  }

  get mustBankItemsUrl() {
    return `${this.baseUrl}/group/${this.groupName}/must-bank-items`;
  }

  get bankPingsEnabledUrl() {
    return `${this.baseUrl}/group/${this.groupName}/bank-pings-enabled`;
  }

  async getStorageLog(since) {
    const params = since ? `?since=${encodeURIComponent(since)}` : "";
    const response = await fetch(`${this.baseUrl}/group/${this.groupName}/get-storage-log${params}`, {
      headers: { Authorization: this.groupToken },
    });
    if (!response.ok) throw new Error(`storage log returned ${response.status}`);
    return response.json();
  }

  // Takes no `since`: this endpoint returns the group's whole ping history
  // (over a thousand entries already), so callers that want a window have to
  // trim it themselves.
  async getBankPingData() {
    const response = await fetch(`${this.baseUrl}/group/${this.groupName}/get-bank-ping-data`, {
      headers: { Authorization: this.groupToken },
    });
    if (!response.ok) throw new Error(`bank ping data returned ${response.status}`);
    return response.json();
  }

  // The bot is a Discord client with a small read-only HTTP surface bolted on,
  // so its command history and health are reachable without opening Railway.
  get botUrl() {
    return "https://jumane-bot-production.up.railway.app";
  }

  async getBotStatus() {
    const response = await fetch(`${this.botUrl}/status`, {
      headers: { Authorization: this.groupToken },
    });
    if (!response.ok) throw new Error(`bot status returned ${response.status}`);
    return response.json();
  }

  async getBotLog(limit = 100) {
    const response = await fetch(`${this.botUrl}/log?limit=${limit}`, {
      headers: { Authorization: this.groupToken },
    });
    if (!response.ok) throw new Error(`bot log returned ${response.status}`);
    return response.json();
  }

  // The DPS planner is its own service: the calculator maths it wraps is
  // GPL-3.0 and this site is BSD, so it stays behind HTTP rather than being
  // bundled in. Hardcoded for now -- unlike baseUrl it is not rewritten at
  // build time, so changing it means changing this line.
  get dpsUrl() {
    return "https://dps-production.up.railway.app";
  }

  async dpsMonsters(query) {
    const response = await fetch(`${this.dpsUrl}/monsters?q=${encodeURIComponent(query)}`, {
      headers: { Authorization: this.groupToken },
    });
    if (!response.ok) throw new Error(`monster search returned ${response.status}`);
    return (await response.json()).matches;
  }

  async dpsPlan(body) {
    const response = await fetch(`${this.dpsUrl}/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: this.groupToken },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    // The service explains its own failures (unknown monster, item nobody
    // owns, no plan fits), so surface that rather than a bare status code.
    if (!response.ok) throw new Error(result.error || `planner returned ${response.status}`);
    return result;
  }

  get gearGoalsUrl() {
    return `${this.baseUrl}/group/${this.groupName}/gear-goals`;
  }

  get requestBankUrl() {
    return `${this.baseUrl}/group/${this.groupName}/request-bank`;
  }

  get requestBankBatchUrl() {
    return `${this.baseUrl}/group/${this.groupName}/request-bank-batch`;
  }

  get womGainsUrl() {
    return `${this.baseUrl}/group/${this.groupName}/wom-gains`;
  }

  get womBossKcTimelineUrl() {
    return `${this.baseUrl}/group/${this.groupName}/wom-boss-kc-timeline`;
  }

  get amILoggedInUrl() {
    return `${this.baseUrl}/group/${this.groupName}/am-i-logged-in`;
  }

  get gePricesUrl() {
    return `${this.baseUrl}/ge-prices`;
  }

  get skillDataUrl() {
    return `${this.baseUrl}/group/${this.groupName}/get-skill-data`;
  }

  get lootDataUrl() {
    return `${this.baseUrl}/group/${this.groupName}/get-loot-data`;
  }

  get deathDataUrl() {
    return `${this.baseUrl}/group/${this.groupName}/get-death-data`;
  }

  get captchaEnabledUrl() {
    return `${this.baseUrl}/captcha-enabled`;
  }

  get collectionLogUrl() {
    return `${this.baseUrl}/group/${this.groupName}/collection-log`;
  }

  setCredentials(groupName, groupToken) {
    this.groupName = groupName;
    this.groupToken = groupToken;
  }

  async restart() {
    const groupName = this.groupName;
    const groupToken = this.groupToken;
    await this.enable(groupName, groupToken);
  }

  async enable(groupName, groupToken) {
    await this.disable();
    this.setCredentials(groupName, groupToken);

    if (!this.enabled) {
      this.enabled = true;
      if (this.exampleDataEnabled) {
        // getGroupInterval is a Promise so we can make sure this method does not leak
        // any intervals with multiple calls to .enable(). This could be possible because of
        // the wait for the item and quest data loads before we create the interval.
        this.getGroupInterval = pubsub.waitForAllEvents("item-data-loaded", "quest-data-loaded").then(() => {
          return utility.callOnInterval(this.getGroupData.bind(this), 5000);
        });
        await this.getGroupInterval;
      } else {
        await pubsub.waitForAllEvents("item-data-loaded", "quest-data-loaded");
        // The real backend now pushes updates over /live instead of being
        // polled every few seconds (see connectLive()), so there's no
        // recurring request left to catch a bad/revoked token on. Check
        // once up front instead -- a token that goes bad *after* this,
        // while still connected, won't be caught; EventSource will just
        // keep quietly retrying the connection rather than redirecting to
        // login. Accepted gap: catching that too would mean bringing back
        // a periodic request, which is exactly what this change removes.
        const loggedIn = await this.amILoggedIn();
        if (!loggedIn.ok) {
          await this.disable();
          window.history.pushState("", "", "/login");
          pubsub.publish("get-group-data");
          return;
        }
        this.connectLive();
      }
    }
  }

  async disable() {
    this.enabled = false;
    this.groupName = undefined;
    this.groupToken = undefined;
    groupData.members = new Map();
    groupData.groupItems = {};
    groupData.filters = [""];
    if (this.liveSource) {
      this.liveSource.close();
      this.liveSource = undefined;
    }
    if (this.getGroupInterval) {
      window.clearInterval(await this.getGroupInterval);
    }
  }

  connectLive() {
    if (this.liveSource) this.liveSource.close();
    const source = new EventSource(this.liveUrl);
    this.liveSource = source;
    source.addEventListener("message", (event) => this.handleLiveMessage(event.data));
  }

  handleLiveMessage(data) {
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }

    if (payload.kind === "full") {
      groupData.update(payload.members);
    } else if (payload.kind === "delta") {
      groupData.updatePartial(payload.members);
    } else {
      return;
    }
    pubsub.publish("get-group-data", groupData);
  }

  async getGroupData() {
    // Only reachable in demo mode -- the real backend pushes updates over
    // /live (see connectLive()) instead of being polled.
    const newGroupData = exampleData.getGroupData();
    groupData.update(newGroupData);
    pubsub.publish("get-group-data", groupData);
  }

  async createGroup(groupName, memberNames, captchaResponse) {
    const response = await fetch(this.createGroupUrl, {
      body: JSON.stringify({ name: groupName, member_names: memberNames, captcha_response: captchaResponse }),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    });

    return response;
  }

  async addMember(memberName) {
    const response = await fetch(this.addMemberUrl, {
      body: JSON.stringify({ name: memberName }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "POST",
    });

    return response;
  }

  async removeMember(memberName) {
    const response = await fetch(this.deleteMemberUrl, {
      body: JSON.stringify({ name: memberName }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "DELETE",
    });

    return response;
  }

  async renameMember(originalName, newName) {
    const response = await fetch(this.renameMemberUrl, {
      body: JSON.stringify({ original_name: originalName, new_name: newName }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "PUT",
    });

    return response;
  }

  async setMemberDiscordId(memberName, discordId) {
    const response = await fetch(this.memberDiscordIdUrl, {
      body: JSON.stringify({ member_name: memberName, discord_id: discordId || null }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "PUT",
    });

    return response;
  }

  async setMemberColor(memberName, color) {
    const response = await fetch(this.memberColorUrl, {
      body: JSON.stringify({ member_name: memberName, color: color || null }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "PUT",
    });

    return response;
  }

  async amILoggedIn() {
    const response = await fetch(this.amILoggedInUrl, {
      headers: { Authorization: this.groupToken },
    });

    return response;
  }

  async getGePrices() {
    const response = await fetch(this.gePricesUrl);
    return response;
  }

  async getSkillData(period) {
    if (this.exampleDataEnabled) {
      const skillData = exampleData.getSkillData(period, groupData);
      return skillData;
    } else {
      const response = await fetch(`${this.skillDataUrl}?period=${period}`, {
        headers: {
          Authorization: this.groupToken,
        },
      });
      return response.json();
    }
  }

  async getCaptchaEnabled() {
    const response = await fetch(this.captchaEnabledUrl);
    return response.json();
  }

  // `since` is optional -- omitted, the backend returns full history (the
  // Discord bot still relies on this). loot-page passes its period
  // selector's cutoff instead, so a page load only downloads what the
  // selected range actually needs rather than the whole, ever-growing
  // history by default.
  async getLootData(since) {
    // No loot fixtures in example-data, so the demo has nothing to show here.
    // Without this the URL is built from an undefined groupName and hits the
    // real backend, which 400s with an empty body -- and the empty body is
    // what made the demo dashboard render "Failed to load SyntaxError".
    if (this.exampleDataEnabled) return [];
    const params = since ? `?since=${encodeURIComponent(since)}` : "";
    const response = await fetch(`${this.lootDataUrl}${params}`, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async getDeathData(since) {
    if (this.exampleDataEnabled) return [];
    const params = since ? `?since=${encodeURIComponent(since)}` : "";
    const response = await fetch(`${this.deathDataUrl}${params}`, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async getMustBankItems() {
    const response = await fetch(this.mustBankItemsUrl, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async tagMustBankItem(itemId) {
    const response = await fetch(this.mustBankItemsUrl, {
      body: JSON.stringify({ item_id: itemId }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "POST",
    });

    return response;
  }

  async untagMustBankItem(itemId) {
    const response = await fetch(this.mustBankItemsUrl, {
      body: JSON.stringify({ item_id: itemId }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "DELETE",
    });

    return response;
  }

  async getBankPingsEnabled() {
    const response = await fetch(this.bankPingsEnabledUrl, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async setBankPingsEnabled(enabled) {
    const response = await fetch(this.bankPingsEnabledUrl, {
      body: JSON.stringify({ enabled }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "PUT",
    });

    return response;
  }

  // Quantities come back already summed per member (the gear page never has
  // bank data locally -- see heavyDataEnabled).
  async getGearGoals() {
    const response = await fetch(this.gearGoalsUrl, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    // A failure body is not JSON, so without this the caller only ever sees a
    // parse error and the status -- 401 vs 404 vs 500, which is the whole
    // diagnosis -- is lost.
    if (!response.ok) throw new Error(`server returned ${response.status}`);
    return response.json();
  }

  // Re-posting an item that is already tracked updates its target quantity.
  async addGearGoal(itemId, targetQuantity) {
    const response = await fetch(this.gearGoalsUrl, {
      body: JSON.stringify({ item_id: itemId, target_quantity: targetQuantity }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "POST",
    });

    return response;
  }

  async deleteGearGoal(id) {
    const response = await fetch(this.gearGoalsUrl, {
      body: JSON.stringify({ id }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "DELETE",
    });

    return response;
  }

  async requestBank(memberName, itemId) {
    const response = await fetch(this.requestBankUrl, {
      body: JSON.stringify({ member_name: memberName, item_id: itemId }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "POST",
    });

    return response;
  }

  // selections: [{ playerName, itemId }]
  async requestBankBatch(selections) {
    const response = await fetch(this.requestBankBatchUrl, {
      body: JSON.stringify({
        requests: selections.map((s) => ({ member_name: s.playerName, item_id: s.itemId })),
      }),
      headers: {
        "Content-Type": "application/json",
        Authorization: this.groupToken,
      },
      method: "POST",
    });

    return response;
  }

  // Fetched only when the collection-log dialog opens (see collection-log.js's
  // load()) -- it used to ride along on every /live connect and delta, which
  // was a steady chunk of egress for data almost nobody was looking at in any
  // given moment.
  async getCollectionLog() {
    if (this.exampleDataEnabled) {
      return exampleData.getCollectionLog();
    }
    const response = await fetch(this.collectionLogUrl, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async getWomGains(period) {
    // Keyed by member name; the render helpers already treat a missing member
    // as "No XP gained", so an empty object is the whole demo story.
    if (this.exampleDataEnabled) return {};
    const response = await fetch(`${this.womGainsUrl}?period=${period}`, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }

  async getWomBossKcTimeline(boss, period) {
    const response = await fetch(`${this.womBossKcTimelineUrl}?boss=${boss}&period=${period}`, {
      headers: {
        Authorization: this.groupToken,
      },
    });
    return response.json();
  }
}

const api = new Api();

export { api };
