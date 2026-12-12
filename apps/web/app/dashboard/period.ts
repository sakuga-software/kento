// KNT-97. The period of the dashboard: the days that "Published reviews" and "Failures" count, in
// UTC days as every number of the dashboard.

/** `?period=`: today, the last 7 days (the default, never in the URL), or the last 30 days. */
export const DASHBOARD_PERIODS = ['today', '7d', '30d'] as const
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number]

export const DEFAULT_DASHBOARD_PERIOD: DashboardPeriod = '7d'

/** The UTC days of each period, today included. */
export const PERIOD_DAYS: Record<DashboardPeriod, number> = { today: 1, '7d': 7, '30d': 30 }

/** The label of the segmented control. */
export const PERIOD_LABELS: Record<DashboardPeriod, string> = { today: 'Today', '7d': '7 d', '30d': '30 d' }

/** The period after the name of a number: "Published reviews · 7 d", "Failures · today". */
export const PERIOD_SUFFIX: Record<DashboardPeriod, string> = { today: 'today', '7d': '7 d', '30d': '30 d' }

/** The period in a sentence: "Published reviews · 7 days, day by day". */
export const PERIOD_LONG: Record<DashboardPeriod, string> = { today: 'today', '7d': '7 days', '30d': '30 days' }

/** The period of a query: an unknown value, or none, is the default (as KNT-195 does for the precision). */
export function readDashboardPeriod(value: string | null): DashboardPeriod {
  return (DASHBOARD_PERIODS as readonly string[]).includes(value ?? '') ? (value as DashboardPeriod) : DEFAULT_DASHBOARD_PERIOD
}
