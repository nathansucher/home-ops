-- Add NEC duty-cycle classification to outlet accessories for accurate load calculation
ALTER TABLE outlet_accessories
ADD COLUMN duty_cycle TEXT NOT NULL DEFAULT 'continuous'
CHECK (duty_cycle IN ('continuous', 'intermittent', 'temporary'));

UPDATE outlet_accessories
SET duty_cycle = 'temporary'
WHERE catalog_key IN (
    'microwave',
    'toaster',
    'coffee_maker',
    'espresso_machine',
    'electric_kettle',
    'air_fryer',
    'instant_pot',
    'blender',
    'stand_mixer',
    'garbage_disposal',
    'range_hood',
    'rice_cooker',
    'recliner_motor',
    'laser_printer',
    'inkjet_printer',
    'standing_desk',
    'hair_dryer',
    'curling_iron',
    'bidet_seat',
    'vacuum_cleaner',
    'clothes_iron',
    'condensate_pump',
    'garage_door_opener',
    'shop_vac',
    'air_compressor_120v',
    'table_saw',
    'treadmill',
    'drill_press',
    'bench_grinder',
    'electric_pressure_washer',
    'pellet_grill',
    'welder_240v',
    'air_compressor_240v',
    'table_saw_240v'
);

UPDATE outlet_accessories
SET duty_cycle = 'intermittent'
WHERE catalog_key IN (
    'refrigerator',
    'chest_freezer',
    'mini_fridge',
    'dishwasher_plug',
    'wine_cooler',
    'ice_maker',
    'projector',
    'desktop_pc',
    'gaming_pc',
    'laptop_charger',
    'phone_charger',
    'towel_warmer',
    'furnace_blower',
    'attic_fan',
    'washing_machine',
    'gas_dryer',
    'sump_pump',
    'tankless_gas_water_heater',
    'heat_pump_water_heater_120v',
    'sewage_ejector_pump',
    'battery_tool_charger',
    'lawn_tool_charger',
    'electric_dryer_240v',
    'electric_range_240v',
    'well_pump_240v'
);
