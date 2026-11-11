use std::sync::LazyLock;

use rand::Rng;
use serde::Deserialize;

#[derive(Deserialize)]
struct Names {
    adjectives: Vec<String>,
    animals: Vec<String>,
}

// A shared pool keeps persisted browser names and server validation in agreement.
static NAMES: LazyLock<Names> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../web/src/device-names.json"))
        .expect("device name pool must be valid")
});

pub fn random_name() -> String {
    let mut rng = rand::rng();
    format!(
        "{} {}",
        NAMES.adjectives[rng.random_range(0..NAMES.adjectives.len())],
        NAMES.animals[rng.random_range(0..NAMES.animals.len())]
    )
}

pub fn valid_name(name: &str) -> bool {
    let Some((adjective, animal)) = name.split_once(' ') else {
        return false;
    };
    NAMES.adjectives.iter().any(|word| word == adjective)
        && NAMES.animals.iter().any(|word| word == animal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn pool_has_4096_distinct_short_names() {
        for words in [&NAMES.adjectives, &NAMES.animals] {
            assert_eq!(words.len(), 64);
            assert_eq!(words.iter().collect::<HashSet<_>>().len(), 64);
            assert!(words.iter().all(|word| {
                !word.is_empty()
                    && word.len() <= 10
                    && word.bytes().all(|b| b.is_ascii_alphabetic())
            }));
        }
        assert!(valid_name(&random_name()));
    }

    #[test]
    fn only_curated_names_are_accepted() {
        assert!(valid_name("Sleepy Otter"));
        assert!(valid_name("Toasty Ladybug"));
        for name in [
            "",
            "Sleepy",
            "sleepy otter",
            "Sleepy  Otter",
            " Sleepy Otter",
            "Sleepy Otter ",
            "Verified Admin",
            "Sleepy\nOtter",
            "Sleepy Оtter",
        ] {
            assert!(!valid_name(name), "accepted {name:?}");
        }
    }
}
