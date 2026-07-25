export function terrainProfileForBiome(biome) {
  const surfaceElevation = biome.surfaceElevation ?? biome.surface_elevation ?? biome.elevation;
  const bedElevation = biome.bedElevation ?? biome.bed_elevation ?? biome.elevation;
  const iceThickness = biome.iceThickness ?? biome.ice_thickness ?? 0;
  const surfaceRelief = biome.surfaceRelief ?? biome.surface_relief ?? biome.relief;
  const bedRelief = biome.bedRelief ?? biome.bed_relief ?? biome.relief;
  const iceGrounding = biome.iceGrounding ?? biome.ice_grounding ?? "none";
  return {
    surface_elevation: surfaceElevation,
    bed_elevation: bedElevation,
    ice_thickness: iceThickness,
    surface_relief: surfaceRelief,
    bed_relief: bedRelief,
    ice_grounding: iceGrounding,
  };
}

export function validateTerrainProfile(biome) {
  const profile = terrainProfileForBiome(biome);
  const errors = [];
  if (!["none", "grounded", "floating"].includes(profile.ice_grounding)) {
    errors.push("ice_grounding must be none, grounded, or floating");
  }
  if (profile.ice_thickness < 0) errors.push("ice_thickness must not be negative");
  if (profile.ice_grounding === "none" && profile.ice_thickness !== 0) {
    errors.push("non-ice biome must have zero ice_thickness");
  }
  if (
    profile.ice_grounding === "grounded"
    && profile.surface_elevation !== profile.bed_elevation + profile.ice_thickness
  ) {
    errors.push("grounded ice must satisfy surface = bed + thickness");
  }
  if (
    profile.ice_grounding === "floating"
    && profile.bed_elevation >= profile.surface_elevation - profile.ice_thickness
  ) {
    errors.push("floating ice must leave seawater between ice base and seabed");
  }
  return errors;
}
