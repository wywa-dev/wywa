#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    Feed,
    Vertical,
}

impl Shape {
    pub const ALL: [Self; 2] = [Self::Feed, Self::Vertical];

    pub const fn size(self) -> (u32, u32) {
        match self {
            Self::Feed => (1080, 1350),
            Self::Vertical => (1008, 1792),
        }
    }

    pub const fn fps(self) -> u32 {
        match self {
            Self::Feed => 60,
            Self::Vertical => 30,
        }
    }

    pub const fn kbps(self) -> u32 {
        10_000
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Feed => "feed",
            Self::Vertical => "vertical",
        }
    }
}

impl std::str::FromStr for Shape {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::ALL.into_iter().find(|shape| shape.name() == value).ok_or_else(|| format!("--shape: {value} (expected feed or vertical)"))
    }
}
