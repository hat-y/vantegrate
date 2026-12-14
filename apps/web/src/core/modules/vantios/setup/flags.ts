/**
 * Per-person monthly cap: hidden in Setup (decision L49, "Oculto en el código; se activa con un
 * cambio chico y deploy"). The backend keeps `userMonthlyCapCents` and enforces it; this only
 * decides whether Setup shows the field and the per-person cap status. Turning it on is changing
 * this constant to `true` and deploying: no switch per tenant (AGENTS.md rule 7).
 *
 * While it is `false` a save still sends the stored cap untouched (the PUT requires the field).
 */
export const VANTIOS_USER_CAP_UI_ENABLED = false;
