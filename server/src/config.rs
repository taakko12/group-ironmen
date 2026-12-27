use serde::{Deserialize, Serialize};

#[derive(Deserialize, Clone)]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}
impl LogLevel {
    pub fn to_string(&self) -> &'static str {
        match self {
            LogLevel::Info => "info",
            LogLevel::Warn => "warn",
            LogLevel::Error => "error",
        }
    }
}
#[derive(Deserialize, Clone)]
pub struct LoggerConfig {
    pub level: LogLevel,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct CaptchaConfig {
    pub enabled: bool,
    pub sitekey: String,
    #[serde(skip_serializing)]
    pub secret: String,
}
#[derive(Deserialize, Clone)]
pub struct Config {
    pub pg: deadpool_postgres::Config,
    #[serde(default = "default_logger_config")]
    pub logger: LoggerConfig,
    #[serde(default = "default_captcha_config")]
    pub hcaptcha: CaptchaConfig,
}
fn default_logger_config() -> LoggerConfig {
    LoggerConfig {
        level: LogLevel::Info,
    }
}
fn default_captcha_config() -> CaptchaConfig {
    CaptchaConfig {
        enabled: false,
        sitekey: "".to_string(),
        secret: "".to_string(),
    }
}
impl Config {
    pub fn from_env() -> Result<Self, Box<dyn std::error::Error>> {
        let config_str = std::fs::read_to_string("config.toml")?;
        Ok(basic_toml::from_str(&config_str)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // config.toml itself is gitignored, so the example is the only checked-in
    // description of the shape. This fails if a field is added to Config
    // without being documented there, or if the example stops parsing.
    #[test]
    fn example_config_parses() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/config.toml.example");
        let text = std::fs::read_to_string(path).expect("config.toml.example should exist");
        let config: Config =
            basic_toml::from_str(&text).expect("config.toml.example should parse into Config");

        // The value that matters: main.rs builds two pools from this, so this
        // is half of the server's real connection ceiling.
        assert_eq!(
            config.pg.pool.expect("example should set pool").max_size,
            16
        );
        assert!(!config.hcaptcha.enabled);
    }
}
