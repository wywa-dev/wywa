//! `look/constellation.json`, the tokens this renderer shares with the story.
//! The repo's copy is compiled in; `--look FILE` reads another. The archetype
//! names and taglines are `copy/archetypes.json`, compiled in, shared by every surface.

use serde_json::Value;

static BUNDLED: &str = include_str!("../../look/constellation.json");
static ARCHETYPES: &str = include_str!("../../copy/archetypes.json");

pub type Rgb = [f32; 3];

#[derive(Clone, Copy)]
pub struct Kind {
    pub from: Rgb,
    pub to: Rgb,
    pub size: (f32, f32),
}

impl Kind {
    pub fn colour(&self, t: f32) -> Rgb {
        mix(self.from, self.to, t)
    }
    pub fn diameter(&self, t: f32) -> f32 {
        self.size.0 + (self.size.1 - self.size.0) * t
    }
}

#[derive(Clone, Copy)]
pub struct Level {
    pub downscale: usize,
    pub radius: f32,
    pub weight: f32,
}

#[derive(Clone, Copy)]
pub struct Vignette {
    pub center: (f32, f32),
    pub scale: (f32, f32),
    pub inner: f32,
    pub outer: f32,
    pub floor: f32,
}

#[derive(Clone)]
pub struct Look {
    pub bg: Rgb,
    pub ink: [u8; 3],
    pub dim: [u8; 3],
    pub warm_ink: [u8; 3],
    pub cool_ink: [u8; 3],
    pub red_ink: [u8; 3],
    pub warm: Kind,
    pub cool: Kind,
    pub red: Kind,
    pub alone_size: f32,
    pub alone_alpha: f32,
    pub dim_alpha: f32,
    pub accent: f32,
    pub body: f32,
    pub hero: f32,
    pub burst: f32,
    pub alpha: (f32, f32),
    pub twinkle_depth: f32,
    pub twinkle_rate: (f32, f32),
    pub sparse_reference: f32,
    pub sparse_max: f32,
    pub sparse_size_pow: f32,
    pub sparse_alpha_pow: f32,
    pub max_points: usize,
    pub glow_core: f32,
    pub glow_halo: f32,
    pub glow_halo_gain: f32,
    pub levels: Vec<Level>,
    pub exposure: f32,
    pub strength: f32,
    pub peak_exposure: f32,
    pub peak_strength: f32,
    pub vignette: Vignette,
    pub dither: f32,
    pub w_hero: f32,
    pub w_number: f32,
    pub w_title: f32,
    pub w_body: f32,
    pub w_label: f32,
    pub s_hero: f32,
    pub headline_min: f32,
    pub s_title: f32,
    pub s_subtitle: f32,
    pub s_body: f32,
    pub s_label: f32,
    pub s_small: f32,
    pub track_label: f32,
    pub track_brand: f32,
    pub ink_secondary: f32,
    pub ink_tertiary: f32,
    pub morph_ms: f32,
    pub fade_ms: f32,
    pub step_ms: f32,
    pub brand: String,
    pub command: String,
    /// `roles.name`: the archetype's name, in its colour token.
    pub name_ink: [u8; 3],
    /// `roles.you`: the person's star, from its points' `from` toward `to` by 0.3.
    pub you: Rgb,
    roles: Value,
    colors: Value,
    archetypes: Value,
}

pub fn hex(s: &str) -> Rgb {
    let v = u32::from_str_radix(s.trim_start_matches('#'), 16).unwrap_or(0xffffff);
    [((v >> 16) & 255) as f32 / 255.0, ((v >> 8) & 255) as f32 / 255.0, (v & 255) as f32 / 255.0]
}

fn hex8(s: &str) -> [u8; 3] {
    let c = hex(s);
    [(c[0] * 255.0).round() as u8, (c[1] * 255.0).round() as u8, (c[2] * 255.0).round() as u8]
}

pub fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

struct J<'a>(&'a Value);

impl<'a> J<'a> {
    fn at(&self, path: &str) -> &'a Value {
        let mut v = self.0;
        for k in path.split('.') {
            v = v.get(k).unwrap_or(&Value::Null);
        }
        v
    }
    fn f(&self, path: &str, d: f32) -> f32 {
        self.at(path).as_f64().map(|v| v as f32).unwrap_or(d)
    }
    fn s(&self, path: &str, d: &str) -> String {
        self.at(path).as_str().unwrap_or(d).to_string()
    }
    fn pair(&self, path: &str, d: (f32, f32)) -> (f32, f32) {
        match self.at(path).as_array() {
            Some(a) if a.len() == 2 => (a[0].as_f64().unwrap_or(d.0 as f64) as f32, a[1].as_f64().unwrap_or(d.1 as f64) as f32),
            _ => d,
        }
    }
    fn kind(&self, path: &str, d: (&str, &str, (f32, f32))) -> Kind {
        Kind {
            from: hex(&self.s(&format!("{path}.from"), d.0)),
            to: hex(&self.s(&format!("{path}.to"), d.1)),
            size: self.pair(&format!("{path}.size"), d.2),
        }
    }
}

impl Look {
    pub fn bundled() -> Look {
        Look::parse(BUNDLED).expect("bundled look parses")
    }

    pub fn load(path: Option<&str>) -> Result<Look, String> {
        match path {
            None => Ok(Look::bundled()),
            Some(p) => {
                let s = std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"))?;
                Look::parse(&s).map_err(|e| format!("{p}: {e}"))
            }
        }
    }

    pub fn parse(s: &str) -> Result<Look, String> {
        let v: Value = serde_json::from_str(s).map_err(|e| e.to_string())?;
        let j = J(&v);
        let levels = j
            .at("bloom.levels")
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|l| Level {
                        downscale: l.get("downscale").and_then(Value::as_u64).unwrap_or(4).max(1) as usize,
                        radius: l.get("radius").and_then(Value::as_f64).unwrap_or(1.0) as f32,
                        weight: l.get("weight").and_then(Value::as_f64).unwrap_or(1.0) as f32,
                    })
                    .collect()
            })
            .unwrap_or_else(|| vec![Level { downscale: 4, radius: 1.0, weight: 0.9 }, Level { downscale: 8, radius: 1.6, weight: 1.4 }]);
        Ok(Look {
            bg: hex(&j.s("color.bg", "#06070a")),
            ink: hex8(&j.s("color.ink", "#efe9de")),
            dim: hex8(&j.s("color.dim", "#b0aca4")),
            warm_ink: hex8(&j.s("color.warm", "#ffce96")),
            cool_ink: hex8(&j.s("color.cool", "#a0beff")),
            red_ink: hex8(&j.s("color.red", "#ff7060")),
            warm: j.kind("points.warm", ("#fff1de", "#ffbe76", (4.2, 6.2))),
            cool: j.kind("points.cool", ("#8eaeff", "#cddaff", (2.6, 4.8))),
            red: j.kind("points.red", ("#ff4a3a", "#ff7b54", (6.0, 9.0))),
            alone_size: j.f("points.alone.sizeGain", 1.35),
            alone_alpha: j.f("points.alone.alphaGain", 1.6),
            dim_alpha: j.f("points.dim.alpha", 0.32),
            accent: j.f("points.accent", 11.0),
            body: j.f("points.body", 16.0),
            hero: j.f("points.hero", 22.0),
            burst: j.f("points.burst", 34.0),
            alpha: j.pair("points.alpha", (0.45, 1.0)),
            twinkle_depth: j.f("points.twinkle.depth", 0.2),
            twinkle_rate: j.pair("points.twinkle.rate", (0.7, 2.3)),
            sparse_reference: j.f("points.sparse.reference", 1500.0),
            sparse_max: j.f("points.sparse.maxBoost", 4.0),
            sparse_size_pow: j.f("points.sparse.sizePower", 0.8),
            sparse_alpha_pow: j.f("points.sparse.alphaPower", 0.6),
            max_points: j.f("points.maxPoints", 12000.0) as usize,
            glow_core: j.f("glow.core", 30.0),
            glow_halo: j.f("glow.halo", 6.0),
            glow_halo_gain: j.f("glow.haloGain", 0.16),
            levels,
            exposure: j.f("bloom.exposure", 1.1),
            strength: j.f("bloom.strength", 0.9),
            peak_exposure: j.f("bloom.peak.exposure", 2.6),
            peak_strength: j.f("bloom.peak.strength", 2.5),
            vignette: Vignette {
                center: j.pair("bloom.vignette.center", (0.5, 0.48)),
                scale: j.pair("bloom.vignette.scale", (1.0, 0.62)),
                inner: j.f("bloom.vignette.inner", 0.08),
                outer: j.f("bloom.vignette.outer", 0.72),
                floor: j.f("bloom.vignette.floor", 0.55),
            },
            dither: j.f("bloom.dither", 1.0 / 255.0),
            w_hero: j.f("type.weight.hero", 260.0),
            w_number: j.f("type.weight.number", 280.0),
            w_title: j.f("type.weight.title", 400.0),
            w_body: j.f("type.weight.body", 400.0),
            w_label: j.f("type.weight.label", 400.0),
            s_hero: j.f("type.size.hero", 220.0),
            headline_min: j.f("type.size.headlineMin", 96.0),
            s_title: j.f("type.size.title", 64.0),
            s_subtitle: j.f("type.size.subtitle", 44.0),
            s_body: j.f("type.size.body", 34.0),
            s_label: j.f("type.size.label", 28.0),
            s_small: j.f("type.size.small", 24.0),
            track_label: j.f("type.tracking.label", 0.04),
            track_brand: j.f("type.tracking.brand", 0.02),
            ink_secondary: j.f("type.inkAlpha.secondary", 0.62),
            ink_tertiary: j.f("type.inkAlpha.tertiary", 0.42),
            morph_ms: j.f("motion.morphMs", 1300.0),
            fade_ms: j.f("motion.textFadeMs", 380.0),
            step_ms: j.f("motion.stepMs", 75.0),
            brand: j.s("brand.name", "while you were out"),
            command: j.s("brand.command", "npx whileyouwereout"),
            name_ink: hex8(&j.s(&format!("color.{}", j.s("roles.name", "warm")), "#ffce96")),
            you: {
                let k = j.kind(&format!("points.{}", j.s("roles.you", "warm")), ("#fff1de", "#ffbe76", (4.2, 6.2)));
                mix(k.from, k.to, 0.3)
            },
            roles: j.at("roles").clone(),
            colors: j.at("color").clone(),
            archetypes: serde_json::from_str(ARCHETYPES).map_err(|e| format!("copy/archetypes.json: {e}"))?,
        })
    }

    /// The colour of a number, by the share key of what it counts (`roles.numbers`, else `roles.otherNumbers`).
    pub fn number_ink(&self, key: &str) -> [u8; 3] {
        let tone = self.roles["numbers"][key].as_str().or_else(|| self.roles["otherNumbers"].as_str()).unwrap_or("ink");
        self.colors[tone].as_str().map(hex8).unwrap_or(self.ink)
    }

    /// Display name and tagline from `copy/archetypes.json`; an unknown id gets "Your constellation" and no tagline.
    pub fn archetype(&self, id: &str) -> (String, String) {
        let field = |k: &str| self.archetypes[id][k].as_str().map(String::from);
        match field("name") {
            Some(name) => (name, field("tagline").unwrap_or_default()),
            None => ("Your constellation".into(), String::new()),
        }
    }
}
