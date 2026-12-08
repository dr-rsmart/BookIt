/**
 * Server-authoritative add-on price catalog (>90% plan, WS5 — "surprises").
 * Mirrors the add-ons defined in src/lib/categoryTemplates.ts so the server can
 * price add-ons from a trusted source instead of client-reported amounts.
 */

export const ADDON_CATALOG: Record<string, number> = {
  // Hair, Beauty & Wellness
  bond_gloss: 280,
  scalp_ritual: 180,
  brow_tint: 160,
  // Fitness & Classes
  grip_socks: 120,
  towel_electrolyte: 65,
  // Sport Facilities
  floodlights: 80,
  racquet_hire: 140,
  new_balls: 130,
  // Tuition
  past_paper_pack: 150,
  diagnostic_report: 220,
  // Restaurants & Cafes
  welcome_mcc: 320,
  celebration_plate: 380,
  // Catering & Events
  waitstaff_bar: 2400,
  stoneware_linen: 1650,
  // Venues & Spaces
  av_pa_pack: 950,
  barista_tea: 1450,
  buffet_lunch: 3200,
  // Home & Trade Services
  sameday_priority: 250,
  coc_report: 450,
  // Automotive
  wheel_alignment: 480,
  aircon_sanitize: 390,
  // Pet Services
  deshed_mask: 160,
  dental_paw_balm: 110,
  tick_flea_rinse: 120,
  // Photography & Creative Services
  extra_retouched: 950,
  hmua_artist: 1400,
  express_48h: 850,
  // Professional Consultations
  doc_pack_review: 950,
  written_memo: 1250,
};

/** Known add-on ids are priced from the catalog; unknown ids keep the (bounded) client price. */
export function catalogAddonPrice(id: unknown, clientPrice: number): number {
  if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(ADDON_CATALOG, id)) {
    return ADDON_CATALOG[id];
  }
  return clientPrice;
}