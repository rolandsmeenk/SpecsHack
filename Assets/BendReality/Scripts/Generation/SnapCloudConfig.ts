/**
 * SnapCloudConfig: where the Lens finds our Snap Cloud backend (project "Bend Reality").
 * Docs: Assets/BendReality/Docs/components/02_Generation.md
 *
 * The anon key is a PUBLIC client key: every app built on Supabase/Snap Cloud ships it. It's safe in this public
 * repo because it can't touch anything we haven't opened. The `generations` table and the `captures` bucket
 * have RLS with no client policies, the `models` bucket is public read-only, and the `meshy` function (which holds
 * the Meshy key as a secret) limits how many generations it starts per hour.
 * Never put the service-role / sb_secret key, or the Meshy key, in the Lens.
 */
export const SNAP_CLOUD = {
  /** The `meshy` edge function: actions shape / skin / status. */
  meshyFunctionUrl: "https://iqtwxwfkyocynohxbewr.snapcloud.dev/functions/v1/meshy",
  anonKey:
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlxdHd4d2ZreW9jeW5vaHhiZXdyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MTQ2OTEsImV4cCI6MjExMjQ5MDY5MX0.yNWotgLtR_gZaZIVjc3yh-Xruq8C5tWDf9hHoT4JAuY",
} as const
