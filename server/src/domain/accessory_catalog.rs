use serde::Serialize;

pub const MAX_ACCESSORIES_PER_OUTLET: i64 = 50;
pub const MIN_ACCESSORY_AMPS: f64 = 0.01;
pub const MAX_ACCESSORY_AMPS: f64 = 200.0;
pub const MAX_ACCESSORY_QUANTITY: i64 = 99;
pub const DEFAULT_LIGHT_FIXTURE_AMPS: f64 = 0.5;
pub const DEFAULT_DUTY_CYCLE: &str = "continuous";

pub const VALID_DUTY_CYCLES: &[&str] = &["continuous", "intermittent", "temporary"];

pub const VALID_ACCESSORY_CATEGORIES: &[&str] = &[
    "kitchen",
    "living",
    "office",
    "bedroom_bath",
    "climate",
    "laundry",
    "garage",
    "major_240v",
    "other",
];

#[derive(Debug, Clone, Serialize)]
pub struct CatalogAccessoryItem {
    pub key: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub default_amps: f64,
    pub voltage: i64,
    pub default_duty_cycle: &'static str,
    pub notes: &'static str,
}

/// Returns the expected nominal voltage for fixture types that support attached loads
/// (outlets and switched loads), or None for other fixture types.
pub fn outlet_expected_voltage(fixture_type: &str) -> Option<i64> {
    match fixture_type {
        "outlet" | "gfci_outlet" | "switch" => Some(120),
        "outlet_240v" => Some(240),
        _ => None,
    }
}

/// Returns the default base load in amps for a fixture itself (excluding plugged-in outlet
/// accessories). Light fixtures contribute a fixed default load; switches contribute 0.
pub fn fixture_base_load_amps(fixture_type: &str) -> f64 {
    match fixture_type {
        "light" => DEFAULT_LIGHT_FIXTURE_AMPS,
        _ => 0.0,
    }
}

/// Rounds amperage values to 2 decimal places to avoid binary float drift in load comparisons.
pub fn round_amps(amps: f64) -> f64 {
    (amps * 100.0).round() / 100.0
}

/// Formats an amperage value with up to 2 decimal places, trimming trailing zeros.
pub fn format_amps_trim(amps: f64) -> String {
    let s = format!("{:.2}", round_amps(amps));
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    trimmed.to_string()
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CircuitLoadSummary {
    pub continuous_amps: f64,
    pub intermittent_amps: f64,
    pub temporary_amps: f64,
    pub max_temporary_amps: f64,
    pub estimated_load_amps: f64,
    pub nec_design_amps: f64,
    pub connected_peak_amps: f64,
}

/// Computes NEC 210.20(A) duty-cycle circuit load metrics.
/// Lights are treated as continuous loads; temporary loads are counted by their largest
/// single-unit draw in operating/design load while connected_peak_amps retains the all-on sum.
pub fn compute_circuit_load_summary(
    continuous_outlet_amps: f64,
    intermittent_outlet_amps: f64,
    temporary_outlet_amps: f64,
    max_temporary_amps: f64,
    light_count: i64,
) -> CircuitLoadSummary {
    let continuous_amps = round_amps(
        continuous_outlet_amps + (light_count.max(0) as f64) * DEFAULT_LIGHT_FIXTURE_AMPS,
    );
    let intermittent_amps = round_amps(intermittent_outlet_amps);
    let temporary_amps = round_amps(temporary_outlet_amps);
    let max_temporary_amps = round_amps(max_temporary_amps);
    let estimated_load_amps = round_amps(continuous_amps + intermittent_amps + max_temporary_amps);
    let nec_design_amps =
        round_amps(continuous_amps * 1.25 + intermittent_amps + max_temporary_amps);
    let connected_peak_amps = round_amps(continuous_amps + intermittent_amps + temporary_amps);

    CircuitLoadSummary {
        continuous_amps,
        intermittent_amps,
        temporary_amps,
        max_temporary_amps,
        estimated_load_amps,
        nec_design_amps,
        connected_peak_amps,
    }
}

pub fn find_catalog_item(key: &str) -> Option<&'static CatalogAccessoryItem> {
    OUTLET_ACCESSORY_CATALOG.iter().find(|item| item.key == key)
}

pub const OUTLET_ACCESSORY_CATALOG: &[CatalogAccessoryItem] = &[
    // Kitchen (120V)
    CatalogAccessoryItem {
        key: "refrigerator",
        name: "Refrigerator",
        category: "kitchen",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Running average ~1.5A; compressor startup/defrost up to 6A",
    },
    CatalogAccessoryItem {
        key: "chest_freezer",
        name: "Chest / Upright Freezer",
        category: "kitchen",
        default_amps: 5.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Compressor defrost/running draw",
    },
    CatalogAccessoryItem {
        key: "mini_fridge",
        name: "Mini Fridge / Beverage Cooler",
        category: "kitchen",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Compact compressor cooler",
    },
    CatalogAccessoryItem {
        key: "microwave",
        name: "Microwave Oven",
        category: "kitchen",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1000-1200W countertop or over-the-range",
    },
    CatalogAccessoryItem {
        key: "toaster",
        name: "Toaster / Toaster Oven",
        category: "kitchen",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1100-1500W heating element",
    },
    CatalogAccessoryItem {
        key: "coffee_maker",
        name: "Drip Coffee Maker",
        category: "kitchen",
        default_amps: 8.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Approx. 1000W brew cycle",
    },
    CatalogAccessoryItem {
        key: "espresso_machine",
        name: "Espresso Machine",
        category: "kitchen",
        default_amps: 11.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1200-1450W boiler/pump",
    },
    CatalogAccessoryItem {
        key: "electric_kettle",
        name: "Electric Kettle",
        category: "kitchen",
        default_amps: 12.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1500W fast boil element",
    },
    CatalogAccessoryItem {
        key: "air_fryer",
        name: "Air Fryer",
        category: "kitchen",
        default_amps: 12.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1400-1700W heating element",
    },
    CatalogAccessoryItem {
        key: "instant_pot",
        name: "Electric Pressure Cooker",
        category: "kitchen",
        default_amps: 8.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Approx. 1000W heating cycle",
    },
    CatalogAccessoryItem {
        key: "slow_cooker",
        name: "Slow Cooker",
        category: "kitchen",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "200-300W warming/cooking",
    },
    CatalogAccessoryItem {
        key: "blender",
        name: "Blender / Food Processor",
        category: "kitchen",
        default_amps: 5.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "500-750W intermittent motor",
    },
    CatalogAccessoryItem {
        key: "stand_mixer",
        name: "Stand Mixer",
        category: "kitchen",
        default_amps: 3.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "300-500W planetary mixer",
    },
    CatalogAccessoryItem {
        key: "dishwasher_plug",
        name: "Dishwasher (Cord-Connected)",
        category: "kitchen",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Heated dry/wash cycle",
    },
    CatalogAccessoryItem {
        key: "garbage_disposal",
        name: "Garbage Disposal",
        category: "kitchen",
        default_amps: 6.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1/2 to 3/4 HP intermittent motor",
    },
    CatalogAccessoryItem {
        key: "range_hood",
        name: "Range Hood / Exhaust Fan",
        category: "kitchen",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Under-cabinet or chimney hood fan and light",
    },
    CatalogAccessoryItem {
        key: "wine_cooler",
        name: "Wine / Beverage Cooler",
        category: "kitchen",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Thermoelectric or compact compressor cooler",
    },
    CatalogAccessoryItem {
        key: "ice_maker",
        name: "Ice Maker",
        category: "kitchen",
        default_amps: 3.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Countertop or under-counter compressor (~300-400W)",
    },
    CatalogAccessoryItem {
        key: "rice_cooker",
        name: "Rice Cooker",
        category: "kitchen",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "700W cooking element",
    },
    // Living Room & Entertainment (120V)
    CatalogAccessoryItem {
        key: "led_tv",
        name: "LED / OLED TV",
        category: "living",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "55-75 inch television (~150-200W)",
    },
    CatalogAccessoryItem {
        key: "soundbar_av",
        name: "Soundbar / AV Receiver",
        category: "living",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Home audio amplifier and subwoofer",
    },
    CatalogAccessoryItem {
        key: "gaming_console",
        name: "Gaming Console",
        category: "living",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Active gameplay draw (~200-250W)",
    },
    CatalogAccessoryItem {
        key: "floor_lamp_led",
        name: "Floor / Table Lamp (LED)",
        category: "living",
        default_amps: 0.2,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "10-25W LED bulb(s)",
    },
    CatalogAccessoryItem {
        key: "floor_lamp_incandescent",
        name: "Floor / Table Lamp (Incandescent)",
        category: "living",
        default_amps: 0.8,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "60-100W incandescent bulb(s)",
    },
    CatalogAccessoryItem {
        key: "aquarium_setup",
        name: "Aquarium Filter & Heater",
        category: "living",
        default_amps: 2.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Tank pump, light, and heater",
    },
    CatalogAccessoryItem {
        key: "projector",
        name: "Home Theater Projector",
        category: "living",
        default_amps: 2.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "250-350W lamp or laser projector",
    },
    CatalogAccessoryItem {
        key: "electric_fireplace",
        name: "Electric Fireplace Insert",
        category: "living",
        default_amps: 12.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "1500W heater plus LED flame effect",
    },
    CatalogAccessoryItem {
        key: "recliner_motor",
        name: "Power Recliner / Lift Chair",
        category: "living",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Intermittent actuator motor",
    },
    // Home Office & Networking (120V)
    CatalogAccessoryItem {
        key: "desktop_pc",
        name: "Desktop Computer",
        category: "office",
        default_amps: 3.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Workstation tower (~350-450W)",
    },
    CatalogAccessoryItem {
        key: "gaming_pc",
        name: "Gaming / High-Power PC",
        category: "office",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "High-wattage GPU workstation (~650-800W)",
    },
    CatalogAccessoryItem {
        key: "laptop_charger",
        name: "Laptop Charger / Dock",
        category: "office",
        default_amps: 0.8,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "65-100W USB-C or brick adapter",
    },
    CatalogAccessoryItem {
        key: "monitor",
        name: "Computer Monitor",
        category: "office",
        default_amps: 0.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "27-34 inch LCD/OLED display (~50-70W)",
    },
    CatalogAccessoryItem {
        key: "laser_printer",
        name: "Laser Printer",
        category: "office",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Fuser warm-up/print surge (~600-800W)",
    },
    CatalogAccessoryItem {
        key: "inkjet_printer",
        name: "Inkjet Printer / Scanner",
        category: "office",
        default_amps: 0.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "30-60W active print draw",
    },
    CatalogAccessoryItem {
        key: "router_modem",
        name: "Wi-Fi Router & Modem",
        category: "office",
        default_amps: 0.3,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Continuous 24/7 networking gear (~25-40W)",
    },
    CatalogAccessoryItem {
        key: "nas_server",
        name: "NAS / Home Server",
        category: "office",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Continuous multi-drive server (~150-250W)",
    },
    CatalogAccessoryItem {
        key: "ups_backup",
        name: "UPS Battery Backup",
        category: "office",
        default_amps: 4.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Charging/pass-through load allowance",
    },
    CatalogAccessoryItem {
        key: "phone_charger",
        name: "Phone / Tablet Charger",
        category: "office",
        default_amps: 0.2,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "20-30W USB power adapter",
    },
    CatalogAccessoryItem {
        key: "network_switch_poe",
        name: "PoE Network Switch",
        category: "office",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Managed PoE+ switch powering APs/cameras (~150-200W)",
    },
    CatalogAccessoryItem {
        key: "server_rack",
        name: "Homelab Server / Rack Gear",
        category: "office",
        default_amps: 5.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Continuous rack equipment (~500-650W)",
    },
    CatalogAccessoryItem {
        key: "3d_printer",
        name: "3D Printer",
        category: "office",
        default_amps: 3.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Heated bed warm-up and print (~350-450W)",
    },
    CatalogAccessoryItem {
        key: "standing_desk",
        name: "Motorized Standing Desk",
        category: "office",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Intermittent dual-motor lift",
    },
    // Bedroom & Bath (120V)
    CatalogAccessoryItem {
        key: "hair_dryer",
        name: "Hair Dryer",
        category: "bedroom_bath",
        default_amps: 15.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1600-1875W intermittent high draw",
    },
    CatalogAccessoryItem {
        key: "curling_iron",
        name: "Curling Iron / Flat Iron",
        category: "bedroom_bath",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "150-200W heating tool",
    },
    CatalogAccessoryItem {
        key: "cpap_machine",
        name: "CPAP Machine",
        category: "bedroom_bath",
        default_amps: 0.6,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "With heated humidifier (~60-80W)",
    },
    CatalogAccessoryItem {
        key: "electric_blanket",
        name: "Electric Blanket / Heating Pad",
        category: "bedroom_bath",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "150-200W continuous overnight draw",
    },
    CatalogAccessoryItem {
        key: "bidet_seat",
        name: "Heated Bidet Toilet Seat",
        category: "bedroom_bath",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Instant water/seat heater (~1200W)",
    },
    CatalogAccessoryItem {
        key: "towel_warmer",
        name: "Electric Towel Warmer",
        category: "bedroom_bath",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "150-200W heated rack",
    },
    // Climate & Air (120V)
    CatalogAccessoryItem {
        key: "space_heater",
        name: "Portable Space Heater",
        category: "climate",
        default_amps: 12.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "1500W continuous heating load",
    },
    CatalogAccessoryItem {
        key: "window_ac_120v",
        name: "Window / Portable A/C (120V)",
        category: "climate",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "8,000-12,000 BTU cooling unit",
    },
    CatalogAccessoryItem {
        key: "dehumidifier",
        name: "Dehumidifier",
        category: "climate",
        default_amps: 5.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "50-70 pint basement dehumidifier",
    },
    CatalogAccessoryItem {
        key: "humidifier",
        name: "Humidifier",
        category: "climate",
        default_amps: 0.5,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Ultrasonic or evaporative fan (~50W)",
    },
    CatalogAccessoryItem {
        key: "air_purifier",
        name: "HEPA Air Purifier",
        category: "climate",
        default_amps: 0.6,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "50-80W continuous fan",
    },
    CatalogAccessoryItem {
        key: "box_fan",
        name: "Box / Pedestal Fan",
        category: "climate",
        default_amps: 0.8,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "70-100W AC motor",
    },
    CatalogAccessoryItem {
        key: "furnace_blower",
        name: "Furnace Blower Motor (120V)",
        category: "climate",
        default_amps: 8.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "1/2 HP PSC blower motor & control board; ECM motors typically 1-4.5A",
    },
    CatalogAccessoryItem {
        key: "attic_fan",
        name: "Attic / Whole-House Fan",
        category: "climate",
        default_amps: 5.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "400-650W ventilation fan motor",
    },
    CatalogAccessoryItem {
        key: "radon_fan",
        name: "Radon Mitigation Fan",
        category: "climate",
        default_amps: 0.8,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "60-100W continuous inline fan",
    },
    CatalogAccessoryItem {
        key: "heat_tape",
        name: "Pipe Heat Tape / Roof Cable",
        category: "climate",
        default_amps: 2.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Self-regulating freeze protection (~200-300W)",
    },
    // Laundry & Utility (120V)
    CatalogAccessoryItem {
        key: "washing_machine",
        name: "Washing Machine",
        category: "laundry",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Motor spin and water heating peak",
    },
    CatalogAccessoryItem {
        key: "gas_dryer",
        name: "Gas Clothes Dryer (120V Motor)",
        category: "laundry",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Drum motor and igniter",
    },
    CatalogAccessoryItem {
        key: "vacuum_cleaner",
        name: "Vacuum Cleaner",
        category: "laundry",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1100-1400W upright or canister",
    },
    CatalogAccessoryItem {
        key: "clothes_iron",
        name: "Clothes Iron / Steamer",
        category: "laundry",
        default_amps: 12.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1400-1500W steam iron",
    },
    CatalogAccessoryItem {
        key: "sump_pump",
        name: "Sump Pump",
        category: "laundry",
        default_amps: 8.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "1/3 to 1/2 HP motor with startup surge",
    },
    CatalogAccessoryItem {
        key: "tankless_gas_water_heater",
        name: "Tankless Gas Water Heater (120V)",
        category: "laundry",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Exhaust fan, igniter, and control board",
    },
    CatalogAccessoryItem {
        key: "heat_pump_water_heater_120v",
        name: "Heat Pump Water Heater (120V)",
        category: "laundry",
        default_amps: 8.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "120V plug-in hybrid heat pump (~900W)",
    },
    CatalogAccessoryItem {
        key: "water_softener",
        name: "Water Softener / Filtration",
        category: "laundry",
        default_amps: 0.3,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Control valve and UV/RO transformer",
    },
    CatalogAccessoryItem {
        key: "sewage_ejector_pump",
        name: "Sewage / Effluent Ejector Pump",
        category: "laundry",
        default_amps: 9.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "1/2 HP submersible pump",
    },
    CatalogAccessoryItem {
        key: "condensate_pump",
        name: "HVAC Condensate Pump",
        category: "laundry",
        default_amps: 0.8,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Intermittent 60-90W drain pump",
    },
    // Garage & Workshop (120V)
    CatalogAccessoryItem {
        key: "garage_door_opener",
        name: "Garage Door Opener",
        category: "garage",
        default_amps: 4.5,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1/2 to 3/4 HP intermittent lift motor",
    },
    CatalogAccessoryItem {
        key: "shop_vac",
        name: "Wet/Dry Shop Vac",
        category: "garage",
        default_amps: 10.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1200W workshop vacuum",
    },
    CatalogAccessoryItem {
        key: "air_compressor_120v",
        name: "Air Compressor (120V)",
        category: "garage",
        default_amps: 12.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Portable tank compressor",
    },
    CatalogAccessoryItem {
        key: "table_saw",
        name: "Table / Miter Saw",
        category: "garage",
        default_amps: 15.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "15A heavy workshop saw",
    },
    CatalogAccessoryItem {
        key: "battery_tool_charger",
        name: "Power Tool Battery Charger",
        category: "garage",
        default_amps: 1.5,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "Rapid lithium-ion tool charger",
    },
    CatalogAccessoryItem {
        key: "ev_charger_l1",
        name: "EV Level 1 Charger (120V)",
        category: "garage",
        default_amps: 12.0,
        voltage: 120,
        default_duty_cycle: "continuous",
        notes: "Continuous 12A portable EVSE (requires 15A+ circuit)",
    },
    CatalogAccessoryItem {
        key: "treadmill",
        name: "Treadmill",
        category: "garage",
        default_amps: 12.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Drive motor under load",
    },
    CatalogAccessoryItem {
        key: "drill_press",
        name: "Drill Press / Band Saw",
        category: "garage",
        default_amps: 6.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1/2 to 3/4 HP benchtop or floor tool",
    },
    CatalogAccessoryItem {
        key: "bench_grinder",
        name: "Bench Grinder / Sander",
        category: "garage",
        default_amps: 4.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1/2 HP workshop motor",
    },
    CatalogAccessoryItem {
        key: "electric_pressure_washer",
        name: "Electric Pressure Washer",
        category: "garage",
        default_amps: 13.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "1500-1800W high-pressure pump",
    },
    CatalogAccessoryItem {
        key: "pellet_grill",
        name: "Pellet Grill / Smoker",
        category: "garage",
        default_amps: 3.0,
        voltage: 120,
        default_duty_cycle: "temporary",
        notes: "Hot rod igniter startup (~300-400W)",
    },
    CatalogAccessoryItem {
        key: "lawn_tool_charger",
        name: "Cordless Mower / Yard Tool Charger",
        category: "garage",
        default_amps: 3.0,
        voltage: 120,
        default_duty_cycle: "intermittent",
        notes: "40V-80V rapid battery charger",
    },
    // Major 240V Appliances & Receptacles
    CatalogAccessoryItem {
        key: "electric_dryer_240v",
        name: "Electric Clothes Dryer (240V)",
        category: "major_240v",
        default_amps: 24.0,
        voltage: 240,
        default_duty_cycle: "intermittent",
        notes: "Typical 30A NEMA 14-30 dryer load",
    },
    CatalogAccessoryItem {
        key: "electric_range_240v",
        name: "Electric Range / Oven (240V)",
        category: "major_240v",
        default_amps: 40.0,
        voltage: 240,
        default_duty_cycle: "intermittent",
        notes: "Typical 40-50A NEMA 14-50 range load",
    },
    CatalogAccessoryItem {
        key: "ev_charger_l2_32a",
        name: "EV Level 2 Charger (32A)",
        category: "major_240v",
        default_amps: 32.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "Continuous 32A EVSE on 40A NEMA 14-50/6-50 circuit",
    },
    CatalogAccessoryItem {
        key: "ev_charger_l2_40a",
        name: "EV Level 2 Charger (40A)",
        category: "major_240v",
        default_amps: 40.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "Continuous 40A EVSE on 50A NEMA 14-50 circuit",
    },
    CatalogAccessoryItem {
        key: "window_ac_240v",
        name: "Large Window / Wall A/C (240V)",
        category: "major_240v",
        default_amps: 12.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "18,000-24,000 BTU 240V unit",
    },
    CatalogAccessoryItem {
        key: "garage_heater_240v",
        name: "240V Garage Unit Heater (5000W)",
        category: "major_240v",
        default_amps: 20.8,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "Continuous 5000W electric workshop heater",
    },
    CatalogAccessoryItem {
        key: "welder_240v",
        name: "MIG / TIG Welder (240V)",
        category: "major_240v",
        default_amps: 30.0,
        voltage: 240,
        default_duty_cycle: "temporary",
        notes: "240V NEMA 6-50 workshop welder",
    },
    CatalogAccessoryItem {
        key: "air_compressor_240v",
        name: "Stationary Air Compressor (240V)",
        category: "major_240v",
        default_amps: 15.0,
        voltage: 240,
        default_duty_cycle: "temporary",
        notes: "3-5 HP 240V shop compressor",
    },
    CatalogAccessoryItem {
        key: "hot_tub_240v",
        name: "Hot Tub / Spa (240V Plug-In)",
        category: "major_240v",
        default_amps: 40.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "240V GFCI-protected spa pack",
    },
    CatalogAccessoryItem {
        key: "air_handler_240v",
        name: "Electric Air Handler / Furnace (240V)",
        category: "major_240v",
        default_amps: 21.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "240V blower + 5 kW heat strip; blower-only 3-8A, larger kits 31-83A",
    },
    CatalogAccessoryItem {
        key: "water_heater_240v",
        name: "Electric Water Heater (240V, 4500W)",
        category: "major_240v",
        default_amps: 18.8,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "Standard dual-element 4500W tank",
    },
    CatalogAccessoryItem {
        key: "mini_split_240v",
        name: "Mini-Split Heat Pump (240V)",
        category: "major_240v",
        default_amps: 15.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "18,000-24,000 BTU inverter heat pump",
    },
    CatalogAccessoryItem {
        key: "well_pump_240v",
        name: "Submersible Well Pump (240V)",
        category: "major_240v",
        default_amps: 10.0,
        voltage: 240,
        default_duty_cycle: "intermittent",
        notes: "3/4 to 1.5 HP deep well pump",
    },
    CatalogAccessoryItem {
        key: "table_saw_240v",
        name: "Cabinet Table Saw / Planer (240V)",
        category: "major_240v",
        default_amps: 13.0,
        voltage: 240,
        default_duty_cycle: "temporary",
        notes: "3 HP 240V woodworking machine",
    },
    CatalogAccessoryItem {
        key: "sauna_heater_240v",
        name: "Sauna Heater (240V, 6 kW)",
        category: "major_240v",
        default_amps: 25.0,
        voltage: 240,
        default_duty_cycle: "continuous",
        notes: "Continuous 6000W electric sauna stove",
    },
];

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn catalog_items_have_unique_keys_and_valid_specs() {
        let mut keys = HashSet::new();
        for item in OUTLET_ACCESSORY_CATALOG {
            assert!(keys.insert(item.key), "Duplicate catalog key '{}'", item.key);
            assert!(!item.name.trim().is_empty(), "Empty name for '{}'", item.key);
            assert!(
                VALID_ACCESSORY_CATEGORIES.contains(&item.category),
                "Invalid category '{}' for '{}'",
                item.category,
                item.key
            );
            assert!(
                matches!(item.voltage, 120 | 240),
                "Invalid voltage {} for '{}'",
                item.voltage,
                item.key
            );
            assert!(
                VALID_DUTY_CYCLES.contains(&item.default_duty_cycle),
                "Invalid default_duty_cycle '{}' for '{}'",
                item.default_duty_cycle,
                item.key
            );
            assert!(
                item.default_amps.is_finite()
                    && (MIN_ACCESSORY_AMPS..=MAX_ACCESSORY_AMPS).contains(&item.default_amps),
                "Invalid amps {} for '{}'",
                item.default_amps,
                item.key
            );
        }
        assert!(OUTLET_ACCESSORY_CATALOG.len() >= 50);
    }

    #[test]
    fn outlet_voltage_mapping_and_rounding() {
        assert_eq!(outlet_expected_voltage("outlet"), Some(120));
        assert_eq!(outlet_expected_voltage("gfci_outlet"), Some(120));
        assert_eq!(outlet_expected_voltage("outlet_240v"), Some(240));
        assert_eq!(outlet_expected_voltage("light"), None);
        assert!(outlet_expected_voltage("outlet").is_some());
        assert_eq!(outlet_expected_voltage("switch"), Some(120));
        assert_eq!(round_amps(12.000000000000002), 12.0);
        assert_eq!(round_amps(2.456), 2.46);
        assert_eq!(format_amps_trim(12.0), "12");
        assert_eq!(format_amps_trim(12.5), "12.5");
        assert_eq!(format_amps_trim(12.02), "12.02");
        assert_eq!(format_amps_trim(12.20), "12.2");
    }

    #[test]
    fn fixture_base_load_includes_lights_and_excludes_switches() {
        assert_eq!(fixture_base_load_amps("light"), DEFAULT_LIGHT_FIXTURE_AMPS);
        assert_eq!(fixture_base_load_amps("switch"), 0.0);
        assert_eq!(fixture_base_load_amps("outlet"), 0.0);
        assert!(find_catalog_item("furnace_blower").is_some());
        assert!(find_catalog_item("air_handler_240v").is_some());
    }

    #[test]
    fn circuit_load_summary_applies_duty_cycle_rules() {
        let pure_cont = compute_circuit_load_summary(10.0, 0.0, 0.0, 0.0, 2);
        assert_eq!(pure_cont.continuous_amps, 11.0);
        assert_eq!(pure_cont.estimated_load_amps, 11.0);
        assert_eq!(pure_cont.nec_design_amps, 13.75);
        assert_eq!(pure_cont.connected_peak_amps, 11.0);

        let pure_temp = compute_circuit_load_summary(0.0, 0.0, 32.5, 12.5, 0);
        assert_eq!(pure_temp.continuous_amps, 0.0);
        assert_eq!(pure_temp.max_temporary_amps, 12.5);
        assert_eq!(pure_temp.estimated_load_amps, 12.5);
        assert_eq!(pure_temp.nec_design_amps, 12.5);
        assert_eq!(pure_temp.connected_peak_amps, 32.5);

        let mixed = compute_circuit_load_summary(3.0, 6.0, 22.5, 12.5, 2);
        assert_eq!(mixed.continuous_amps, 4.0);
        assert_eq!(mixed.intermittent_amps, 6.0);
        assert_eq!(mixed.temporary_amps, 22.5);
        assert_eq!(mixed.max_temporary_amps, 12.5);
        assert_eq!(mixed.estimated_load_amps, 22.5);
        assert_eq!(mixed.nec_design_amps, 23.5);
        assert_eq!(mixed.connected_peak_amps, 32.5);
    }
}
