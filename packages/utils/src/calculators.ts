/**
 * `/calculators` — unit conversion, BMI, TDEE, VAT, tip, discount,
 * percentage, savings, GPA and zakat. Pure functions, typed validation,
 * money rounded only at the end. No dependencies beyond core.
 */
export {
  type BmiCategory,
  type BmiOptions,
  type BmiResult,
  calculateBmi,
  calculateTdee,
  TDEE_ACTIVITY_LEVELS,
  type TdeeActivity,
  type TdeeOptions,
  type TdeeResult,
} from './calculators/body.js';
export {
  DEFAULT_MAX_EXPRESSION_DEPTH,
  DEFAULT_MAX_EXPRESSION_LENGTH,
  type EvaluateExpressionOptions,
  type ExpressionErrorReason,
  type ExpressionResult,
  evaluateExpression,
} from './calculators/expression.js';
export {
  type CourseGrade,
  calculateGpa,
  type GpaOptions,
  type GpaResult,
  type GpaScale,
} from './calculators/gpa.js';
export {
  calculateDiscount,
  calculateSavings,
  calculateTip,
  calculateVat,
  calculateZakat,
  type DiscountResult,
  NISAB_GOLD_GRAMS,
  NISAB_SILVER_GRAMS,
  percentageOf,
  percentChange,
  type SavingsResult,
  type TipResult,
  type VatOptions,
  type VatResult,
  ZAKAT_RATE_PERCENT,
  type ZakatInput,
  type ZakatResult,
} from './calculators/money.js';
export { finiteNumber, inRange } from './calculators/number.js';
export {
  type ConvertOptions,
  convertData,
  convertLength,
  convertMass,
  convertTemperature,
  convertTime,
  convertVolume,
  DATA_UNITS,
  type DataUnit,
  LENGTH_UNITS,
  type LengthUnit,
  MASS_UNITS,
  type MassUnit,
  type TemperatureUnit,
  TIME_UNITS,
  type TimeUnit,
  VOLUME_UNITS,
  type VolumeUnit,
} from './calculators/unit.js';
