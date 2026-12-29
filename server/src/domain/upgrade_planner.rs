use std::collections::{BTreeMap, HashMap, HashSet};

use crate::models::panel::{BreakerDto, PanelDetailDto};
use crate::models::upgrade::{
    BomBreakerGroup, BomDto, SplitFixtureItem, UpgradeMappingDto, UpgradeWarning,
};

#[derive(Debug, Clone)]
pub struct SourceFixtureRef {
    pub fixture_id: String,
    pub fixture_name: String,
    pub floor_name: String,
    pub room_name: Option<String>,
    pub breaker_id: String,
}

#[derive(Debug, Clone)]
pub struct UpgradeMappingRef {
    pub source_breaker_id: String,
    pub target_breaker_id: Option<String>,
    pub action: String,
}

/// Resolves the projected target breaker for a source-panel fixture before cutover.
/// Mirrors `execute_cutover_inside_tx`, validating split overrides against current
/// candidate targets so stale override rows cannot leak load to unmapped breakers.
pub fn resolve_projected_target_breaker(
    fixture_id: &str,
    source_mappings: &[&UpgradeMappingRef],
    overrides: &HashMap<String, Option<String>>,
) -> Option<String> {
    if source_mappings.is_empty() || source_mappings.iter().all(|m| m.action == "retire") {
        return None;
    }

    if source_mappings.iter().any(|m| m.action == "split") || source_mappings.len() >= 2 {
        let candidate_targets: HashSet<&str> = source_mappings
            .iter()
            .filter_map(|m| m.target_breaker_id.as_deref())
            .collect();
        return overrides
            .get(fixture_id)
            .and_then(|opt| opt.as_deref())
            .filter(|tid| candidate_targets.contains(tid))
            .map(str::to_string);
    }

    source_mappings
        .first()
        .and_then(|m| m.target_breaker_id.clone())
}

pub struct UpgradeAnalysis {
    pub unmapped_source_breaker_ids: Vec<String>,
    pub split_fixtures: Vec<SplitFixtureItem>,
    pub warnings: Vec<UpgradeWarning>,
    pub bom: BomDto,
    pub blocking_errors: Vec<String>,
}

pub fn compute_upgrade_analysis(
    upgrade_status: &str,
    source_panel: &PanelDetailDto,
    target_panel: &PanelDetailDto,
    mappings: &[UpgradeMappingDto],
    source_fixtures: &[SourceFixtureRef],
    overrides: &HashMap<String, Option<String>>,
) -> UpgradeAnalysis {
    let source_map: HashMap<&str, &BreakerDto> = source_panel
        .breakers
        .iter()
        .map(|b| (b.id.as_str(), b))
        .collect();
    let target_map: HashMap<&str, &BreakerDto> = target_panel
        .breakers
        .iter()
        .map(|b| (b.id.as_str(), b))
        .collect();

    let mut mappings_by_source: HashMap<&str, Vec<&UpgradeMappingDto>> = HashMap::new();
    for m in mappings {
        mappings_by_source
            .entry(m.source_breaker_id.as_str())
            .or_default()
            .push(m);
    }

    // 1. Drift detection: non-blank source breakers lacking any mapping row
    let mut unmapped_source_breaker_ids = Vec::new();
    for b in &source_panel.breakers {
        if b.device_role == "blank" {
            continue;
        }
        if !mappings_by_source.contains_key(b.id.as_str()) {
            unmapped_source_breaker_ids.push(b.id.clone());
        }
    }

    // 2. Split-circuit fixture overrides completeness check
    let mut split_fixtures = Vec::new();
    let mut blocking_errors = Vec::new();

    if upgrade_status == "completed" {
        blocking_errors.push("Upgrade has already been executed.".to_string());
    } else if upgrade_status == "cancelled" {
        blocking_errors.push("Cancelled upgrade plans cannot be executed.".to_string());
    } else {
        if source_panel.status != "active" {
            blocking_errors.push("Source panel is no longer active.".to_string());
        }
        if target_panel.status != "planned" {
            blocking_errors.push("Target panel is not in planned status.".to_string());
        }
    }

    if !unmapped_source_breaker_ids.is_empty() {
        blocking_errors.push(format!(
            "{} source breaker(s) are not yet mapped (source panel may have changed).",
            unmapped_source_breaker_ids.len()
        ));
    }

    for (&src_id, src_mappings) in &mappings_by_source {
        let target_ids: Vec<String> = src_mappings
            .iter()
            .filter_map(|m| m.target_breaker_id.clone())
            .collect();
        let is_split =
            src_mappings.iter().any(|m| m.action == "split") || target_ids.len() >= 2;

        if !is_split {
            continue;
        }

        let src_label = source_map
            .get(src_id)
            .map(|b| {
                if b.label.trim().is_empty() {
                    "Unnamed source circuit".to_string()
                } else {
                    b.label.clone()
                }
            })
            .unwrap_or_else(|| "Unknown".to_string());

        let linked_fixtures: Vec<&SourceFixtureRef> = source_fixtures
            .iter()
            .filter(|f| f.breaker_id == src_id)
            .collect();

        for fx in linked_fixtures {
            let override_entry = overrides.get(&fx.fixture_id);
            let is_valid_override = match override_entry {
                Some(Some(tid)) => target_ids.contains(tid),
                Some(None) => true, // Explicitly marked unassigned
                None => false,
            };

            if !is_valid_override {
                blocking_errors.push(format!(
                    "Split circuit '{}' requires assigning fixture '{}' to a target breaker.",
                    src_label, fx.fixture_name
                ));
            }

            split_fixtures.push(SplitFixtureItem {
                fixture_id: fx.fixture_id.clone(),
                fixture_name: fx.fixture_name.clone(),
                floor_name: fx.floor_name.clone(),
                room_name: fx.room_name.clone(),
                source_breaker_id: src_id.to_string(),
                source_breaker_label: src_label.clone(),
                candidate_target_breaker_ids: target_ids.clone(),
                assigned_target_breaker_id: override_entry.cloned().flatten(),
                is_explicitly_set: is_valid_override,
            });
        }
    }

    // 3. Electrical swap guardrails: MWBC (handle_tie_group), aluminum, ungrounded
    let mut warnings = Vec::new();

    for b in &source_panel.breakers {
        if !mappings_by_source.contains_key(b.id.as_str()) {
            continue;
        }
        let is_retired = mappings_by_source[b.id.as_str()]
            .iter()
            .all(|m| m.action == "retire");
        if is_retired {
            continue;
        }

        let label = if b.label.trim().is_empty() {
            "Unnamed circuit"
        } else {
            b.label.trim()
        };

        if b.conductor_material == "aluminum" {
            warnings.push(UpgradeWarning {
                severity: "warning".to_string(),
                code: "aluminum_circuit_swap".to_string(),
                source_breaker_id: Some(b.id.clone()),
                target_breaker_id: None,
                message: format!(
                    "{label}: Aluminum conductor — verify CO/ALR or Al/Cu-rated terminals/pigtails during panel swap."
                ),
            });
        }
        if b.is_grounded == "no" {
            warnings.push(UpgradeWarning {
                severity: "info".to_string(),
                code: "ungrounded_circuit_swap".to_string(),
                source_breaker_id: Some(b.id.clone()),
                target_breaker_id: None,
                message: format!(
                    "{label}: Ungrounded 2-wire circuit — use GFCI protection + 'No Equipment Ground' labeling where required."
                ),
            });
        }
    }

    // Group mapped source breakers by handle_tie_group (MWBC)
    let mut mwbc_groups: HashMap<&str, Vec<&BreakerDto>> = HashMap::new();
    for b in &source_panel.breakers {
        if let Some(group) = b.handle_tie_group.as_deref().map(str::trim)
            && !group.is_empty()
        {
            mwbc_groups.entry(group).or_default().push(b);
        }
    }

    for (group, members) in mwbc_groups {
        let mut mapped_targets: Vec<&BreakerDto> = Vec::new();
        for m in &members {
            if let Some(m_rows) = mappings_by_source.get(m.id.as_str()) {
                for row in m_rows {
                    if let Some(tid) = row.target_breaker_id.as_deref()
                        && let Some(tb) = target_map.get(tid)
                    {
                        mapped_targets.push(*tb);
                    }
                }
            }
        }

        if mapped_targets.len() >= 2 {
            let has_1p_gfci_afci = mapped_targets.iter().any(|tb| {
                tb.poles == 1 && matches!(tb.protection_type.as_str(), "gfci" | "afci" | "dual")
            });
            if has_1p_gfci_afci {
                warnings.push(UpgradeWarning {
                    severity: "warning".to_string(),
                    code: "mwbc_1p_afci_gfci".to_string(),
                    source_breaker_id: members.first().map(|m| m.id.clone()),
                    target_breaker_id: mapped_targets.first().map(|t| t.id.clone()),
                    message: format!(
                        "MWBC '{group}' is mapped onto 1-pole AFCI/GFCI breaker(s). Shared neutrals on separate 1-pole AFCI/GFCI devices nuisance-trip — use a 2-pole common-trip breaker instead."
                    ),
                });
            }

            let mut legs: HashSet<&str> = HashSet::new();
            for tb in &mapped_targets {
                for leg in &tb.phase_legs {
                    legs.insert(leg.as_str());
                }
            }
            if legs.len() == 1 {
                let leg = legs.into_iter().next().unwrap();
                warnings.push(UpgradeWarning {
                    severity: "warning".to_string(),
                    code: "mwbc_same_leg_swap".to_string(),
                    source_breaker_id: members.first().map(|m| m.id.clone()),
                    target_breaker_id: mapped_targets.first().map(|t| t.id.clone()),
                    message: format!(
                        "MWBC '{group}' lands only on phase {leg} in the target panel — place opposite legs on L1 & L2 (or a 2-pole breaker) to avoid overloading the shared neutral."
                    ),
                });
            }
        }
    }

    // 4. BOM / Shopping list aggregation
    let mut grouped: BTreeMap<(i64, Option<i64>, String, String), Vec<String>> = BTreeMap::new();
    let mut filler_plate_count = 0usize;
    let mut spare_breaker_count = 0usize;

    for tb in &target_panel.breakers {
        if tb.device_role == "blank" {
            filler_plate_count += 1;
            continue;
        }
        if tb.device_role == "spare" {
            spare_breaker_count += 1;
        }
        let key = (
            tb.poles,
            tb.amperage,
            tb.protection_type.clone(),
            tb.device_role.clone(),
        );
        let label = if tb.label.trim().is_empty() {
            format!("{}A {}P", tb.amperage.unwrap_or(0), tb.poles)
        } else {
            tb.label.clone()
        };
        grouped.entry(key).or_default().push(label);
    }

    let breaker_groups = grouped
        .into_iter()
        .map(
            |((poles, amperage, protection_type, device_role), labels)| BomBreakerGroup {
                poles,
                amperage,
                protection_type,
                device_role,
                quantity: labels.len(),
                labels,
            },
        )
        .collect();

    let mut new_accessories = Vec::new();
    let mut carried_over_accessories = Vec::new();
    for acc in &target_panel.accessories {
        if acc.source_accessory_id.is_some() {
            carried_over_accessories.push(acc.clone());
        } else {
            new_accessories.push(acc.clone());
        }
    }

    let bom = BomDto {
        target_panel_name: target_panel.name.clone(),
        target_manufacturer: target_panel.manufacturer.clone(),
        target_model_number: target_panel.model_number.clone(),
        main_amperage: target_panel.main_amperage,
        total_slots: target_panel.total_slots,
        plug_on_neutral: target_panel.plug_on_neutral,
        breaker_groups,
        filler_plate_count,
        spare_breaker_count,
        new_accessories,
        carried_over_accessories,
    };

    UpgradeAnalysis {
        unmapped_source_breaker_ids,
        split_fixtures,
        warnings,
        bom,
        blocking_errors,
    }
}
