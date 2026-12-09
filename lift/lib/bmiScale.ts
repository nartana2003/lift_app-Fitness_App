/** The BMI scale bar runs from MIN to MAX; values outside sit at the nearest end. Healthy is 18.5 to 25 (17.5% to 50%). */
const BMI_SCALE_MIN = 15;
const BMI_SCALE_MAX = 35;

/** Dot position along the bar as a percentage (0 to 100), or null when there is no BMI. */
export function bmiDotPercent(bmi: number): number | null {
  if (!Number.isFinite(bmi) || bmi <= 0) return null;
  const p = ((bmi - BMI_SCALE_MIN) / (BMI_SCALE_MAX - BMI_SCALE_MIN)) * 100;
  return Math.min(100, Math.max(0, p));
}
