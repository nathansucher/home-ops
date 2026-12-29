use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::domain::accessory_catalog::{format_amps_trim, round_amps};
use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PhaseLeg {
    L1,
    L2,
}

impl std::fmt::Display for PhaseLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl PhaseLeg {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::L1 => "L1",
            Self::L2 => "L2",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SlotClaim {
    pub slot_number: i64,
    pub half_slot: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ElectricalWarning {
    pub severity: String, // "warning" | "info"
    pub code: String,
    pub breaker_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct PanelValidationConfig {
    pub status: String,
    pub panel_role: String,
    pub bus_type: String,
    pub breaker_style: String,
    pub column_layout: String,
    pub phase_layout: String,
    pub total_slots: i64,
    pub split_upper_slots: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct BreakerPlacementInput {
    pub id: Option<String>,
    pub bus_section: String,
    pub handle_tie_group: Option<String>,
    pub poles: i64,
    pub amperage: Option<i64>,
    pub circuit_voltage: Option<String>,
    pub wire_gauge: Option<String>,
    pub conductor_material: String,
    pub is_grounded: String,
    pub protection_type: String,
    pub device_role: String,
    pub label: String,
    pub slots: Vec<SlotClaim>,
    pub estimated_load_amps: f64,
    pub continuous_load_amps: f64,
    pub nec_design_amps: f64,
    pub has_120v_outlet_fixtures: bool,
    pub has_240v_outlet_fixtures: bool,
}

pub const VALID_PANEL_STATUSES: &[&str] = &["active", "planned", "archived"];
pub const VALID_PANEL_ROLES: &[&str] = &["main_service", "subpanel", "meter_main"];
pub const VALID_BUS_TYPES: &[&str] = &["main_breaker", "main_lug", "split_bus"];
pub const VALID_BREAKER_STYLES: &[&str] = &["toggle", "pushmatic"];
pub const VALID_COLUMN_LAYOUTS: &[&str] = &["odd_even", "sequential", "single"];
pub const VALID_PHASE_LAYOUTS: &[&str] =
    &["alternating_rows", "split_columns", "alternating_single"];
pub const VALID_BUS_SECTIONS: &[&str] = &["main", "upper", "lower"];
pub const VALID_PROTECTION_TYPES: &[&str] = &["standard", "gfci", "afci", "dual", "gfep"];
pub const VALID_DEVICE_ROLES: &[&str] = &[
    "branch",
    "surge_protector",
    "subpanel_feeder",
    "lower_bus_main",
    "generator_interlock",
    "solar_backfeed",
    "battery_inverter",
    "spare",
    "blank",
];
pub const VALID_CIRCUIT_VOLTAGES: &[&str] = &["120V", "240V", "120/240V"];
pub const VALID_CONDUCTOR_MATERIALS: &[&str] = &["copper", "aluminum", "copper_clad", "unknown"];
pub const VALID_GROUNDED_STATES: &[&str] = &["yes", "no", "unknown"];

pub fn slot_phase_leg(
    slot_number: i64,
    column_layout: &str,
    phase_layout: &str,
    total_slots: i64,
) -> PhaseLeg {
    match phase_layout {
        "alternating_single" => {
            if slot_number % 2 == 1 {
                PhaseLeg::L1
            } else {
                PhaseLeg::L2
            }
        }
        "split_columns" => match column_layout {
            "odd_even" => {
                if slot_number % 2 == 1 {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
            "sequential" => {
                let half = (total_slots + 1) / 2;
                if slot_number <= half {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
            _ => {
                if slot_number % 2 == 1 {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
        },
        // alternating_rows (default modern panel)
        _ => match column_layout {
            "odd_even" => {
                let row = (slot_number - 1) / 2;
                if row % 2 == 0 {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
            "sequential" => {
                let half = (total_slots + 1) / 2;
                let row = (slot_number - 1) % half;
                if row % 2 == 0 {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
            _ => {
                if slot_number % 2 == 1 {
                    PhaseLeg::L1
                } else {
                    PhaseLeg::L2
                }
            }
        },
    }
}

pub fn validate_panel_config(cfg: &PanelValidationConfig) -> Result<(), AppError> {
    if !VALID_PANEL_STATUSES.contains(&cfg.status.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid panel status '{}'",
            cfg.status
        )));
    }
    if !VALID_PANEL_ROLES.contains(&cfg.panel_role.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid panel_role '{}'",
            cfg.panel_role
        )));
    }
    if !VALID_BUS_TYPES.contains(&cfg.bus_type.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid bus_type '{}'",
            cfg.bus_type
        )));
    }
    if !VALID_BREAKER_STYLES.contains(&cfg.breaker_style.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid breaker_style '{}'",
            cfg.breaker_style
        )));
    }
    if !VALID_COLUMN_LAYOUTS.contains(&cfg.column_layout.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid column_layout '{}'",
            cfg.column_layout
        )));
    }
    if !VALID_PHASE_LAYOUTS.contains(&cfg.phase_layout.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid phase_layout '{}'",
            cfg.phase_layout
        )));
    }

    if cfg.total_slots < 1 || cfg.total_slots > 120 {
        return Err(AppError::BadRequest(
            "total_slots must be between 1 and 120".to_string(),
        ));
    }

    if cfg.column_layout != "single" && cfg.total_slots % 2 != 0 {
        return Err(AppError::BadRequest(
            "2-column panels must have an even total_slots count".to_string(),
        ));
    }

    if cfg.column_layout == "single" && cfg.phase_layout != "alternating_single" {
        return Err(AppError::BadRequest(
            "Single-column panels must use phase_layout 'alternating_single'".to_string(),
        ));
    }

    if cfg.column_layout != "single"
        && !matches!(
            cfg.phase_layout.as_str(),
            "alternating_rows" | "split_columns"
        )
    {
        return Err(AppError::BadRequest(
            "2-column panels must use 'alternating_rows' or 'split_columns' phase_layout"
                .to_string(),
        ));
    }

    if cfg.bus_type == "split_bus" {
        if cfg.column_layout != "odd_even" {
            return Err(AppError::BadRequest(
                "split_bus panels require column_layout 'odd_even'".to_string(),
            ));
        }
        let Some(upper) = cfg.split_upper_slots else {
            return Err(AppError::BadRequest(
                "split_bus panels require split_upper_slots".to_string(),
            ));
        };
        if upper <= 0 || upper >= cfg.total_slots || upper % 2 != 0 {
            return Err(AppError::BadRequest(
                "split_upper_slots must be a positive even number strictly less than total_slots"
                    .to_string(),
            ));
        }
    }

    Ok(())
}

pub fn validate_breaker_placement(
    panel: &PanelValidationConfig,
    candidate: &BreakerPlacementInput,
    existing: &[BreakerPlacementInput],
    exclude_breaker_id: Option<&str>,
) -> Result<(), AppError> {
    validate_breaker_enums(candidate)?;

    if candidate.slots.is_empty() {
        return Err(AppError::BadRequest(
            "Breaker must claim at least one slot".to_string(),
        ));
    }
    if candidate.slots.len() > 6 {
        return Err(AppError::BadRequest(
            "Breaker cannot claim more than 6 half-slots".to_string(),
        ));
    }

    // Deduplicate check & slot bounds
    let mut seen_claims: HashSet<(i64, String)> = HashSet::new();
    for claim in &candidate.slots {
        if claim.half_slot != "A" && claim.half_slot != "B" {
            return Err(AppError::BadRequest(format!(
                "Invalid half_slot '{}': must be 'A' or 'B'",
                claim.half_slot
            )));
        }
        if claim.slot_number < 1 || claim.slot_number > panel.total_slots {
            return Err(AppError::BadRequest(format!(
                "Slot {} is out of bounds (1..={})",
                claim.slot_number, panel.total_slots
            )));
        }
        if !seen_claims.insert((claim.slot_number, claim.half_slot.clone())) {
            return Err(AppError::BadRequest(format!(
                "Duplicate slot claim {}{}",
                claim.slot_number, claim.half_slot
            )));
        }
    }

    // Split-bus section rules
    if panel.bus_type == "split_bus" {
        let upper_max = panel.split_upper_slots.unwrap_or(0);
        match candidate.bus_section.as_str() {
            "upper" => {
                for claim in &candidate.slots {
                    if claim.slot_number > upper_max {
                        return Err(AppError::BadRequest(format!(
                            "Upper bus breaker slot {} exceeds split_upper_slots ({})",
                            claim.slot_number, upper_max
                        )));
                    }
                }
            }
            "lower" => {
                for claim in &candidate.slots {
                    if claim.slot_number <= upper_max {
                        return Err(AppError::BadRequest(format!(
                            "Lower bus breaker slot {} falls inside upper bus section (1..={})",
                            claim.slot_number, upper_max
                        )));
                    }
                }
            }
            other => {
                return Err(AppError::BadRequest(format!(
                    "split_bus panels require bus_section 'upper' or 'lower', got '{other}'"
                )));
            }
        }
    } else if candidate.bus_section != "main" {
        return Err(AppError::BadRequest(
            "Non-split-bus panels must use bus_section 'main'".to_string(),
        ));
    }

    if candidate.device_role == "lower_bus_main" {
        if panel.bus_type != "split_bus" {
            return Err(AppError::BadRequest(
                "Lower-Bus Main can only be used in a split-bus panel.".to_string(),
            ));
        }
        if candidate.bus_section != "upper" {
            let upper_max = panel.split_upper_slots.unwrap_or(0);
            return Err(AppError::BadRequest(format!(
                "Lower-Bus Main must be placed in the Upper Bus (currently slots 1–{upper_max}), since it sits in the upper section and feeds power down to the lower bus. If your physical Lower-Bus Main is in a higher slot number, increase \"Upper Bus Slots\" in Panel Settings first."
            )));
        }
        let has_other_lower_main = existing.iter().any(|b| {
            b.id.as_deref() != exclude_breaker_id && b.device_role == "lower_bus_main"
        });
        if has_other_lower_main {
            return Err(AppError::Conflict(
                "This split-bus panel already has a designated lower_bus_main breaker".to_string(),
            ));
        }
    }

    // Geometry & pole validation
    validate_breaker_geometry(panel, candidate)?;

    // Slot collision check against existing breakers
    let mut existing_claims: HashMap<(i64, &str), &str> = HashMap::new();
    for b in existing {
        if b.id.as_deref() == exclude_breaker_id {
            continue;
        }
        let name = if b.label.trim().is_empty() {
            "existing breaker"
        } else {
            b.label.as_str()
        };
        for s in &b.slots {
            existing_claims.insert((s.slot_number, s.half_slot.as_str()), name);
        }
    }

    let mut collisions: Vec<String> = Vec::new();
    for claim in &candidate.slots {
        if let Some(other_label) =
            existing_claims.get(&(claim.slot_number, claim.half_slot.as_str()))
        {
            collisions.push(format!(
                "{}{} ({})",
                claim.slot_number, claim.half_slot, other_label
            ));
        }
    }

    if !collisions.is_empty() {
        collisions.sort();
        return Err(AppError::Conflict(format!(
            "Slot collision at: {}",
            collisions.join(", ")
        )));
    }

    Ok(())
}

pub fn validate_panel_resize(
    new_cfg: &PanelValidationConfig,
    existing: &[BreakerPlacementInput],
) -> Result<(), AppError> {
    validate_panel_config(new_cfg)?;

    let mut invalid_details: Vec<String> = Vec::new();
    for b in existing {
        let mut adjusted = b.clone();
        if new_cfg.bus_type != "split_bus" {
            adjusted.bus_section = "main".to_string();
        } else if adjusted.bus_section == "main" {
            let upper_max = new_cfg.split_upper_slots.unwrap_or(0);
            let all_upper = adjusted.slots.iter().all(|s| s.slot_number <= upper_max);
            adjusted.bus_section = if all_upper {
                "upper".to_string()
            } else {
                "lower".to_string()
            };
        }

        if let Err(err) =
            validate_breaker_placement(new_cfg, &adjusted, &[], adjusted.id.as_deref())
        {
            let slots_str = adjusted
                .slots
                .iter()
                .map(|s| format!("{}{}", s.slot_number, s.half_slot))
                .collect::<Vec<_>>()
                .join(",");
            let label = if adjusted.label.trim().is_empty() {
                "Unnamed"
            } else {
                adjusted.label.trim()
            };
            invalid_details.push(format!("{label} [slots {slots_str}]: {err}"));
        }
    }

    if !invalid_details.is_empty() {
        return Err(AppError::Conflict(format!(
            "Panel layout change conflicts with existing breakers: {}",
            invalid_details.join("; ")
        )));
    }

    Ok(())
}

fn validate_breaker_enums(candidate: &BreakerPlacementInput) -> Result<(), AppError> {
    if !VALID_BUS_SECTIONS.contains(&candidate.bus_section.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid bus_section '{}'",
            candidate.bus_section
        )));
    }
    if !(1..=3).contains(&candidate.poles) {
        return Err(AppError::BadRequest(
            "poles must be 1, 2, or 3".to_string(),
        ));
    }
    if let Some(amp) = candidate.amperage
        && !(1..=1000).contains(&amp)
    {
        return Err(AppError::BadRequest(
            "amperage must be between 1 and 1000".to_string(),
        ));
    }
    if let Some(v) = candidate.circuit_voltage.as_deref()
        && !VALID_CIRCUIT_VOLTAGES.contains(&v)
    {
        return Err(AppError::BadRequest(format!(
            "Invalid circuit_voltage '{v}'"
        )));
    }
    if !VALID_CONDUCTOR_MATERIALS.contains(&candidate.conductor_material.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid conductor_material '{}'",
            candidate.conductor_material
        )));
    }
    if !VALID_GROUNDED_STATES.contains(&candidate.is_grounded.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid is_grounded '{}'",
            candidate.is_grounded
        )));
    }
    if !VALID_PROTECTION_TYPES.contains(&candidate.protection_type.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid protection_type '{}'",
            candidate.protection_type
        )));
    }
    if !VALID_DEVICE_ROLES.contains(&candidate.device_role.as_str()) {
        return Err(AppError::BadRequest(format!(
            "Invalid device_role '{}'",
            candidate.device_role
        )));
    }
    Ok(())
}

fn validate_breaker_geometry(
    panel: &PanelValidationConfig,
    candidate: &BreakerPlacementInput,
) -> Result<(), AppError> {
    // Group half-slots by slot_number
    let mut by_slot: BTreeMap<i64, Vec<&str>> = BTreeMap::new();
    for c in &candidate.slots {
        by_slot.entry(c.slot_number).or_default().push(&c.half_slot);
    }

    let slot_nums: Vec<i64> = by_slot.keys().copied().collect();
    let is_filler_or_spare = matches!(candidate.device_role.as_str(), "blank" | "spare");

    match candidate.poles {
        1 => {
            if slot_nums.len() != 1 {
                return Err(AppError::BadRequest(
                    "1-pole breakers can only occupy a single slot".to_string(),
                ));
            }
        }
        2 => {
            if slot_nums.len() != 2 {
                return Err(AppError::BadRequest(
                    "2-pole breakers must span 2 slots".to_string(),
                ));
            }
            let s1 = slot_nums[0];
            let s2 = slot_nums[1];
            let c1 = by_slot[&s1].len();
            let c2 = by_slot[&s2].len();

            if c1 == 2 && c2 == 2 {
                // Full-height 2-pole breaker across 2 slots (vertical OR horizontal depending on phase_layout)
                let vertical_ok = is_vertically_adjacent(
                    s1,
                    s2,
                    &panel.column_layout,
                    panel.total_slots,
                );
                let horizontal_ok = is_horizontally_adjacent(
                    s1,
                    s2,
                    &panel.column_layout,
                    panel.total_slots,
                );

                match panel.phase_layout.as_str() {
                    "split_columns" => {
                        if !horizontal_ok && !vertical_ok {
                            return Err(AppError::BadRequest(format!(
                                "2-pole slots {s1} and {s2} are not adjacent"
                            )));
                        }
                    }
                    _ => {
                        if !vertical_ok {
                            return Err(AppError::BadRequest(format!(
                                "2-pole breaker in {} layout must span vertically adjacent slots in the same column (got {s1} and {s2})",
                                panel.phase_layout
                            )));
                        }
                    }
                }
            } else if c1 == 1 && c2 == 1 {
                // Quad inner/outer 2-pole breaker: must be vertically adjacent in the same column
                if !is_vertically_adjacent(s1, s2, &panel.column_layout, panel.total_slots) {
                    return Err(AppError::BadRequest(format!(
                        "Quad 2-pole half-slots ({s1} and {s2}) must be vertically adjacent in the same column"
                    )));
                }
            } else {
                return Err(AppError::BadRequest(
                    "2-pole breaker must claim either both halves of 2 slots or 1 half-slot on each of 2 adjacent slots (quad)".to_string(),
                ));
            }

            if !is_filler_or_spare {
                let leg1 = slot_phase_leg(
                    s1,
                    &panel.column_layout,
                    &panel.phase_layout,
                    panel.total_slots,
                );
                let leg2 = slot_phase_leg(
                    s2,
                    &panel.column_layout,
                    &panel.phase_layout,
                    panel.total_slots,
                );
                if leg1 == leg2 {
                    return Err(AppError::BadRequest(format!(
                        "2-pole breaker slots {s1} and {s2} are both on phase {leg1}; a 240V breaker/SPD must span both L1 and L2"
                    )));
                }
            }
        }
        3 => {
            if slot_nums.len() != 3 || by_slot.values().any(|v| v.len() != 2) {
                return Err(AppError::BadRequest(
                    "3-pole breakers must claim 3 full vertically adjacent slots".to_string(),
                ));
            }
            if !is_vertically_adjacent(
                slot_nums[0],
                slot_nums[1],
                &panel.column_layout,
                panel.total_slots,
            ) || !is_vertically_adjacent(
                slot_nums[1],
                slot_nums[2],
                &panel.column_layout,
                panel.total_slots,
            ) {
                return Err(AppError::BadRequest(
                    "3-pole breaker slots must be vertically adjacent in the same column"
                        .to_string(),
                ));
            }
        }
        _ => unreachable!(),
    }

    Ok(())
}

fn is_vertically_adjacent(s1: i64, s2: i64, column_layout: &str, total_slots: i64) -> bool {
    match column_layout {
        "odd_even" => s2 == s1 + 2 && (s1 % 2 == s2 % 2),
        "sequential" => {
            let half = (total_slots + 1) / 2;
            s2 == s1 + 1 && ((s1 <= half && s2 <= half) || (s1 > half && s2 > half))
        }
        "single" => s2 == s1 + 1,
        _ => false,
    }
}

fn is_horizontally_adjacent(s1: i64, s2: i64, column_layout: &str, total_slots: i64) -> bool {
    match column_layout {
        "odd_even" => s1 % 2 == 1 && s2 == s1 + 1,
        "sequential" => {
            let half = (total_slots + 1) / 2;
            s1 <= half && s2 == s1 + half
        }
        _ => false,
    }
}

pub fn compute_panel_warnings(
    panel: &PanelValidationConfig,
    breakers: &[BreakerPlacementInput],
) -> Vec<ElectricalWarning> {
    let mut warnings = Vec::new();

    // 1. Split-bus "Rule of Six" & generator interlock warnings
    if panel.bus_type == "split_bus" {
        let upper_disconnects = breakers
            .iter()
            .filter(|b| {
                b.bus_section == "upper" && !matches!(b.device_role.as_str(), "blank" | "spare")
            })
            .count();
        if upper_disconnects > 6 {
            warnings.push(ElectricalWarning {
                severity: "warning".to_string(),
                code: "split_bus_rule_of_six".to_string(),
                breaker_id: None,
                message: format!(
                    "Split-bus upper section has {upper_disconnects} disconnects (NEC 'Rule of Six' allows at most 6)."
                ),
            });
        }
    }

    // 2. Per-breaker load, conductor, Pushmatic hardware, and interlock checks
    for b in breakers {
        if b.device_role == "blank" {
            continue;
        }
        let label = if b.label.trim().is_empty() {
            "Unnamed breaker"
        } else {
            b.label.trim()
        };

        if let Some(amp) = b.amperage
            && amp > 0
            && b.estimated_load_amps.is_finite()
            && b.continuous_load_amps.is_finite()
            && b.nec_design_amps.is_finite()
            && (b.estimated_load_amps > 0.0 || b.nec_design_amps > 0.0)
        {
            let load = round_amps(b.estimated_load_amps);
            let cont = round_amps(b.continuous_load_amps);
            let nec = round_amps(b.nec_design_amps);
            let limit = amp as f64;
            let limit_80 = round_amps(limit * 0.8);
            let load_str = format_amps_trim(load);
            let cont_str = format_amps_trim(cont);
            let nec_str = format_amps_trim(nec);
            let limit_80_str = format_amps_trim(limit_80);
            if load > limit {
                let mut pct = ((load / limit) * 100.0).round() as i64;
                if pct <= 100 {
                    pct = 101;
                }
                warnings.push(ElectricalWarning {
                    severity: "warning".to_string(),
                    code: "circuit_overload".to_string(),
                    breaker_id: b.id.clone(),
                    message: format!(
                        "{label}: Estimated operating load ({load_str}A) exceeds {amp}A breaker rating ({pct}%)."
                    ),
                });
            } else if nec > limit {
                let message = if (load - cont).abs() < 0.005 {
                    let mut pct = ((cont / limit) * 100.0).round() as i64;
                    if pct <= 80 {
                        pct = 81;
                    }
                    format!(
                        "{label}: Continuous load ({cont_str}A) exceeds 80% NEC continuous limit ({limit_80_str}A) for a {amp}A breaker ({pct}%)."
                    )
                } else {
                    let mut nec_pct = ((nec / limit) * 100.0).round() as i64;
                    if nec_pct <= 100 {
                        nec_pct = 101;
                    }
                    let non_cont_str = format_amps_trim(round_amps((load - cont).max(0.0)));
                    format!(
                        "{label}: NEC design load ({nec_str}A = 125% × {cont_str}A continuous + {non_cont_str}A non-continuous) exceeds {amp}A breaker capacity ({nec_pct}%)."
                    )
                };
                warnings.push(ElectricalWarning {
                    severity: "warning".to_string(),
                    code: "circuit_high_load".to_string(),
                    breaker_id: b.id.clone(),
                    message,
                });
            }
        }

        if b.has_240v_outlet_fixtures
            && (b.poles == 1 || b.circuit_voltage.as_deref() == Some("120V"))
        {
            warnings.push(ElectricalWarning {
                severity: "warning".to_string(),
                code: "fixture_voltage_mismatch".to_string(),
                breaker_id: b.id.clone(),
                message: format!(
                    "{label}: A 240V receptacle is linked to a 1-pole or 120V breaker; verify circuit voltage and poles."
                ),
            });
        }
        if b.has_120v_outlet_fixtures && b.circuit_voltage.as_deref() == Some("240V") {
            warnings.push(ElectricalWarning {
                severity: "warning".to_string(),
                code: "fixture_voltage_mismatch".to_string(),
                breaker_id: b.id.clone(),
                message: format!(
                    "{label}: A 120V outlet is linked to a 240V-only breaker (without neutral); verify circuit wiring."
                ),
            });
        }

        if b.device_role == "spare" {
            continue;
        }

        if b.device_role == "generator_interlock" && panel.bus_type == "split_bus" {
            warnings.push(ElectricalWarning {
                severity: "warning".to_string(),
                code: "split_bus_interlock".to_string(),
                breaker_id: b.id.clone(),
                message: format!(
                    "{label}: Standard mechanical generator interlocks are generally incompatible with split-bus panels lacking a single main breaker."
                ),
            });
        }

        if panel.breaker_style == "pushmatic" {
            if b.device_role == "surge_protector" {
                warnings.push(ElectricalWarning {
                    severity: "info".to_string(),
                    code: "pushmatic_no_plugon_spd".to_string(),
                    breaker_id: b.id.clone(),
                    message: format!(
                        "{label}: Bulldog Pushmatic panels have no plug-on SPD; track external SPDs under Panel Accessories linked to a 2-pole breaker."
                    ),
                });
            }
            if matches!(
                b.protection_type.as_str(),
                "gfci" | "afci" | "dual"
            ) {
                warnings.push(ElectricalWarning {
                    severity: "info".to_string(),
                    code: "pushmatic_no_gfci_breaker".to_string(),
                    breaker_id: b.id.clone(),
                    message: format!(
                        "{label}: Bulldog Pushmatic panels lack native GFCI/AFCI breakers; protection is typically via a dead-front GFCI or upstream GFCI receptacle."
                    ),
                });
            }
        }

        if let (Some(amp), Some(gauge)) = (b.amperage, b.wire_gauge.as_deref()) {
            let max_amp = match (gauge, b.conductor_material.as_str()) {
                ("14 AWG", "aluminum") => Some(0),
                ("14 AWG", _) => Some(15),
                ("12 AWG", "aluminum") => Some(15),
                ("12 AWG", _) => Some(20),
                ("10 AWG", "aluminum") => Some(25),
                ("10 AWG", _) => Some(30),
                ("8 AWG", "aluminum") => Some(40),
                ("8 AWG", _) => Some(50),
                ("6 AWG", "aluminum") => Some(50),
                ("6 AWG", _) => Some(65),
                _ => None,
            };

            if let Some(limit) = max_amp {
                if limit == 0 {
                    warnings.push(ElectricalWarning {
                        severity: "warning".to_string(),
                        code: "aluminum_branch_wire".to_string(),
                        breaker_id: b.id.clone(),
                        message: format!(
                            "{label}: 14 AWG aluminum branch wiring is non-standard and requires qualified evaluation."
                        ),
                    });
                } else if amp > limit {
                    warnings.push(ElectricalWarning {
                        severity: "warning".to_string(),
                        code: "overfused_conductor".to_string(),
                        breaker_id: b.id.clone(),
                        message: format!(
                            "{label}: {amp}A breaker exceeds typical NEC ampacity ({limit}A) for {gauge} ({}) wire.",
                            b.conductor_material
                        ),
                    });
                }
            }

            if b.conductor_material == "aluminum" && matches!(gauge, "12 AWG" | "10 AWG") {
                warnings.push(ElectricalWarning {
                    severity: "info".to_string(),
                    code: "aluminum_branch_caution".to_string(),
                    breaker_id: b.id.clone(),
                    message: format!(
                        "{label}: Aluminum {gauge} branch circuit — ensure CO/ALR devices or approved Al/Cu connectors are used."
                    ),
                });
            }
        }
    }

    // 3. MWBC (handle_tie_group) same-leg check
    let mut tie_groups: HashMap<&str, Vec<&BreakerPlacementInput>> = HashMap::new();
    for b in breakers {
        if let Some(group) = b.handle_tie_group.as_deref().map(str::trim)
            && !group.is_empty()
        {
            tie_groups.entry(group).or_default().push(b);
        }
    }

    for (group, members) in tie_groups {
        if members.len() >= 2 {
            let mut legs: HashSet<PhaseLeg> = HashSet::new();
            for m in &members {
                for s in &m.slots {
                    legs.insert(slot_phase_leg(
                        s.slot_number,
                        &panel.column_layout,
                        &panel.phase_layout,
                        panel.total_slots,
                    ));
                }
            }
            if legs.len() == 1 {
                let leg = legs.into_iter().next().unwrap();
                warnings.push(ElectricalWarning {
                    severity: "warning".to_string(),
                    code: "mwbc_same_leg".to_string(),
                    breaker_id: members[0].id.clone(),
                    message: format!(
                        "MWBC handle-tie group '{group}' lands only on phase {leg} — shared neutral will carry double current unless moved to opposite legs (L1 & L2)."
                    ),
                });
            }
        }
    }

    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bulldog_panel() -> PanelValidationConfig {
        PanelValidationConfig {
            status: "active".to_string(),
            panel_role: "main_service".to_string(),
            bus_type: "split_bus".to_string(),
            breaker_style: "pushmatic".to_string(),
            column_layout: "odd_even".to_string(),
            phase_layout: "split_columns".to_string(),
            total_slots: 20,
            split_upper_slots: Some(8),
        }
    }

    fn modern_panel() -> PanelValidationConfig {
        PanelValidationConfig {
            status: "active".to_string(),
            panel_role: "main_service".to_string(),
            bus_type: "main_breaker".to_string(),
            breaker_style: "toggle".to_string(),
            column_layout: "odd_even".to_string(),
            phase_layout: "alternating_rows".to_string(),
            total_slots: 40,
            split_upper_slots: None,
        }
    }

    fn full_slots(nums: &[i64]) -> Vec<SlotClaim> {
        nums.iter()
            .flat_map(|&n| {
                [
                    SlotClaim {
                        slot_number: n,
                        half_slot: "A".to_string(),
                    },
                    SlotClaim {
                        slot_number: n,
                        half_slot: "B".to_string(),
                    },
                ]
            })
            .collect()
    }

    fn mk_breaker(id: &str, poles: i64, slots: Vec<SlotClaim>) -> BreakerPlacementInput {
        BreakerPlacementInput {
            id: Some(id.to_string()),
            bus_section: "main".to_string(),
            handle_tie_group: None,
            poles,
            amperage: Some(20),
            circuit_voltage: Some(if poles == 2 {
                "240V".to_string()
            } else {
                "120V".to_string()
            }),
            wire_gauge: Some("12 AWG".to_string()),
            conductor_material: "copper".to_string(),
            is_grounded: "yes".to_string(),
            protection_type: "standard".to_string(),
            device_role: "branch".to_string(),
            label: format!("Breaker {id}"),
            slots,
            estimated_load_amps: 0.0,
            continuous_load_amps: 0.0,
            nec_design_amps: 0.0,
            has_120v_outlet_fixtures: false,
            has_240v_outlet_fixtures: false,
        }
    }

    #[test]
    fn phase_legs_match_modern_and_bulldog_layouts() {
        // Modern odd_even alternating_rows: 1,2 = L1; 3,4 = L2; 5,6 = L1
        assert_eq!(
            slot_phase_leg(1, "odd_even", "alternating_rows", 40),
            PhaseLeg::L1
        );
        assert_eq!(
            slot_phase_leg(2, "odd_even", "alternating_rows", 40),
            PhaseLeg::L1
        );
        assert_eq!(
            slot_phase_leg(3, "odd_even", "alternating_rows", 40),
            PhaseLeg::L2
        );
        assert_eq!(
            slot_phase_leg(4, "odd_even", "alternating_rows", 40),
            PhaseLeg::L2
        );

        // Bulldog Pushmatic split_columns: odds (left) = L1, evens (right) = L2
        assert_eq!(
            slot_phase_leg(1, "odd_even", "split_columns", 20),
            PhaseLeg::L1
        );
        assert_eq!(
            slot_phase_leg(3, "odd_even", "split_columns", 20),
            PhaseLeg::L1
        );
        assert_eq!(
            slot_phase_leg(2, "odd_even", "split_columns", 20),
            PhaseLeg::L2
        );
        assert_eq!(
            slot_phase_leg(4, "odd_even", "split_columns", 20),
            PhaseLeg::L2
        );
    }

    #[test]
    fn bulldog_horizontal_2pole_succeeds_and_vertical_2pole_same_leg_fails() {
        let panel = bulldog_panel();

        // Horizontal 1 & 2 spans L1 + L2
        let mut upper_main = mk_breaker("u1", 2, full_slots(&[1, 2]));
        upper_main.bus_section = "upper".to_string();
        upper_main.device_role = "lower_bus_main".to_string();
        assert!(validate_breaker_placement(&panel, &upper_main, &[], None).is_ok());

        // Vertical 1 & 3 on Bulldog split_columns hits L1 + L1 -> rejected
        let mut bad_vert = mk_breaker("u2", 2, full_slots(&[1, 3]));
        bad_vert.bus_section = "upper".to_string();
        assert!(validate_breaker_placement(&panel, &bad_vert, &[], None).is_err());
    }

    #[test]
    fn modern_vertical_2pole_and_quad_and_tandem_work_and_collide_properly() {
        let panel = modern_panel();

        // Quad outer 1A & 3B + quad inner 1B & 3A
        let quad_outer_a = mk_breaker(
            "q1",
            1,
            vec![SlotClaim {
                slot_number: 1,
                half_slot: "A".to_string(),
            }],
        );
        let quad_inner = mk_breaker(
            "q2",
            2,
            vec![
                SlotClaim {
                    slot_number: 1,
                    half_slot: "B".to_string(),
                },
                SlotClaim {
                    slot_number: 3,
                    half_slot: "A".to_string(),
                },
            ],
        );
        let quad_outer_b = mk_breaker(
            "q3",
            1,
            vec![SlotClaim {
                slot_number: 3,
                half_slot: "B".to_string(),
            }],
        );

        assert!(validate_breaker_placement(&panel, &quad_inner, std::slice::from_ref(&quad_outer_a), None).is_ok());
        assert!(
            validate_breaker_placement(
                &panel,
                &quad_outer_b,
                &[quad_outer_a.clone(), quad_inner.clone()],
                None
            )
            .is_ok()
        );

        // Collision on 1B
        let colliding = mk_breaker("c1", 1, full_slots(&[1]));
        let err =
            validate_breaker_placement(&panel, &colliding, &[quad_outer_a, quad_inner], None)
                .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));

        // Modern horizontal 1 & 2 is same-leg L1 -> rejected
        let bad_horiz = mk_breaker("h1", 2, full_slots(&[1, 2]));
        assert!(validate_breaker_placement(&panel, &bad_horiz, &[], None).is_err());
    }

    #[test]
    fn warnings_catch_overfused_wire_and_same_leg_mwbc() {
        let panel = modern_panel();
        let mut b1 = mk_breaker("b1", 1, full_slots(&[1]));
        b1.amperage = Some(20);
        b1.wire_gauge = Some("14 AWG".to_string());
        b1.handle_tie_group = Some("kit-mwbc".to_string());

        let mut b2 = mk_breaker("b2", 1, full_slots(&[2]));
        b2.handle_tie_group = Some("kit-mwbc".to_string());

        let warnings = compute_panel_warnings(&panel, &[b1, b2]);
        assert!(warnings.iter().any(|w| w.code == "overfused_conductor"));
        assert!(warnings.iter().any(|w| w.code == "mwbc_same_leg"));
    }

    #[test]
    fn circuit_load_warnings_respect_80_and_100_percent_thresholds() {
        let panel = modern_panel();

        let mut at_80 = mk_breaker("b_ok", 1, full_slots(&[1]));
        at_80.amperage = Some(15);
        at_80.wire_gauge = Some("14 AWG".to_string());
        at_80.estimated_load_amps = 12.0;
        at_80.continuous_load_amps = 12.0;
        at_80.nec_design_amps = 15.0;

        let mut over_80 = mk_breaker("b_high", 1, full_slots(&[3]));
        over_80.amperage = Some(15);
        over_80.wire_gauge = Some("14 AWG".to_string());
        over_80.estimated_load_amps = 12.5;
        over_80.continuous_load_amps = 12.5;
        over_80.nec_design_amps = 15.63;

        let mut over_100 = mk_breaker("b_over", 1, full_slots(&[5]));
        over_100.amperage = Some(15);
        over_100.wire_gauge = Some("14 AWG".to_string());
        over_100.estimated_load_amps = 16.0;
        over_100.continuous_load_amps = 16.0;
        over_100.nec_design_amps = 20.0;

        let warnings = compute_panel_warnings(&panel, &[at_80, over_80, over_100]);

        assert!(!warnings.iter().any(|w| w.breaker_id.as_deref() == Some("b_ok")));

        let high: Vec<_> = warnings
            .iter()
            .filter(|w| w.breaker_id.as_deref() == Some("b_high"))
            .collect();
        assert_eq!(high.len(), 1);
        assert_eq!(high[0].code, "circuit_high_load");

        let over: Vec<_> = warnings
            .iter()
            .filter(|w| w.breaker_id.as_deref() == Some("b_over"))
            .collect();
        assert_eq!(over.len(), 1);
        assert_eq!(over[0].code, "circuit_overload");
    }

    #[test]
    fn duty_cycle_warnings_distinguish_continuous_and_non_continuous_loads() {
        let panel = modern_panel();

        let mut temp_12_5 = mk_breaker("b_t125", 1, full_slots(&[1]));
        temp_12_5.amperage = Some(15);
        temp_12_5.wire_gauge = Some("14 AWG".to_string());
        temp_12_5.estimated_load_amps = 12.5;
        temp_12_5.continuous_load_amps = 0.0;
        temp_12_5.nec_design_amps = 12.5;

        let mut temp_15 = mk_breaker("b_t150", 1, full_slots(&[3]));
        temp_15.amperage = Some(15);
        temp_15.wire_gauge = Some("14 AWG".to_string());
        temp_15.estimated_load_amps = 15.0;
        temp_15.continuous_load_amps = 0.0;
        temp_15.nec_design_amps = 15.0;

        // 8A continuous + 6A intermittent -> 14A operating, 16A NEC design -> circuit_high_load
        let mut mixed_high = mk_breaker("b_mhigh", 1, full_slots(&[5]));
        mixed_high.amperage = Some(15);
        mixed_high.wire_gauge = Some("14 AWG".to_string());
        mixed_high.estimated_load_amps = 14.0;
        mixed_high.continuous_load_amps = 8.0;
        mixed_high.nec_design_amps = 16.0;

        // 4A continuous + 9A intermittent -> 13A operating, 14A NEC design -> ok
        let mut mixed_ok = mk_breaker("b_mok", 1, full_slots(&[7]));
        mixed_ok.amperage = Some(15);
        mixed_ok.wire_gauge = Some("14 AWG".to_string());
        mixed_ok.estimated_load_amps = 13.0;
        mixed_ok.continuous_load_amps = 4.0;
        mixed_ok.nec_design_amps = 14.0;

        // 3A continuous + 12.5A temporary -> 15.5A operating -> circuit_overload
        let mut mixed_over = mk_breaker("b_mover", 1, full_slots(&[9]));
        mixed_over.amperage = Some(15);
        mixed_over.wire_gauge = Some("14 AWG".to_string());
        mixed_over.estimated_load_amps = 15.5;
        mixed_over.continuous_load_amps = 3.0;
        mixed_over.nec_design_amps = 16.25;

        let warnings = compute_panel_warnings(
            &panel,
            &[temp_12_5, temp_15, mixed_high, mixed_ok, mixed_over],
        );

        assert!(!warnings.iter().any(|w| w.breaker_id.as_deref() == Some("b_t125")));
        assert!(!warnings.iter().any(|w| w.breaker_id.as_deref() == Some("b_t150")));
        assert!(!warnings.iter().any(|w| w.breaker_id.as_deref() == Some("b_mok")));

        let w_mhigh = warnings
            .iter()
            .find(|w| w.breaker_id.as_deref() == Some("b_mhigh"))
            .unwrap();
        assert_eq!(w_mhigh.code, "circuit_high_load");
        assert!(w_mhigh.message.contains("16A = 125% × 8A continuous + 6A non-continuous"));

        let w_mover = warnings
            .iter()
            .find(|w| w.breaker_id.as_deref() == Some("b_mover"))
            .unwrap();
        assert_eq!(w_mover.code, "circuit_overload");
    }

    #[test]
    fn fractional_load_warnings_and_fixture_voltage_mismatch_are_accurate() {
        let panel = modern_panel();

        let mut frac_high = mk_breaker("b_fh", 1, full_slots(&[1]));
        frac_high.amperage = Some(15);
        frac_high.wire_gauge = Some("14 AWG".to_string());
        frac_high.estimated_load_amps = 12.02;
        frac_high.continuous_load_amps = 12.02;
        frac_high.nec_design_amps = 15.03;

        let mut frac_over = mk_breaker("b_fo", 1, full_slots(&[3]));
        frac_over.amperage = Some(15);
        frac_over.wire_gauge = Some("14 AWG".to_string());
        frac_over.estimated_load_amps = 15.04;
        frac_over.continuous_load_amps = 15.04;
        frac_over.nec_design_amps = 18.8;

        let mut high_200a = mk_breaker("b_200", 2, full_slots(&[5, 7]));
        high_200a.amperage = Some(200);
        high_200a.circuit_voltage = Some("240V".to_string());
        high_200a.wire_gauge = None;
        high_200a.estimated_load_amps = 200.01;
        high_200a.continuous_load_amps = 200.01;
        high_200a.nec_design_amps = 250.01;

        let mut mis_240_on_1p = mk_breaker("b_m240", 1, full_slots(&[9]));
        mis_240_on_1p.has_240v_outlet_fixtures = true;

        let mut mis_120_on_240 = mk_breaker("b_m120", 2, full_slots(&[11, 13]));
        mis_120_on_240.circuit_voltage = Some("240V".to_string());
        mis_120_on_240.has_120v_outlet_fixtures = true;

        let mut valid_multi = mk_breaker("b_ok_multi", 2, full_slots(&[15, 17]));
        valid_multi.circuit_voltage = Some("120/240V".to_string());
        valid_multi.has_120v_outlet_fixtures = true;
        valid_multi.has_240v_outlet_fixtures = true;

        let warnings = compute_panel_warnings(
            &panel,
            &[
                frac_high,
                frac_over,
                high_200a,
                mis_240_on_1p,
                mis_120_on_240,
                valid_multi,
            ],
        );

        let w_fh = warnings
            .iter()
            .find(|w| w.breaker_id.as_deref() == Some("b_fh"))
            .unwrap();
        assert!(w_fh.message.contains("12.02A"));
        assert!(w_fh.message.contains("(81%)"));
        assert!(!w_fh.message.contains("(80%)"));

        let w_fo = warnings
            .iter()
            .find(|w| w.breaker_id.as_deref() == Some("b_fo"))
            .unwrap();
        assert!(w_fo.message.contains("15.04A"));
        assert!(w_fo.message.contains("(101%)"));
        assert!(!w_fo.message.contains("(100%)"));

        let w_200 = warnings
            .iter()
            .find(|w| w.breaker_id.as_deref() == Some("b_200"))
            .unwrap();
        assert!(w_200.message.contains("200.01A"));
        assert!(w_200.message.contains("101%"));

        assert!(warnings
            .iter()
            .any(|w| w.breaker_id.as_deref() == Some("b_m240") && w.code == "fixture_voltage_mismatch"));
        assert!(warnings
            .iter()
            .any(|w| w.breaker_id.as_deref() == Some("b_m120") && w.code == "fixture_voltage_mismatch"));
        assert!(!warnings
            .iter()
            .any(|w| w.breaker_id.as_deref() == Some("b_ok_multi") && w.code == "fixture_voltage_mismatch"));
    }
}
