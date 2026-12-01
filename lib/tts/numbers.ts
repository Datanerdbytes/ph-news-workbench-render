const SMALL_NUMBERS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;

const TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

const SCALE_NAMES = [
  "",
  "thousand",
  "million",
  "billion",
  "trillion",
  "quadrillion",
  "quintillion",
  "sextillion",
  "septillion",
  "octillion",
  "nonillion",
  "decillion",
] as const;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const ORDINAL_WORDS: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  four: "fourth",
  five: "fifth",
  six: "sixth",
  seven: "seventh",
  eight: "eighth",
  nine: "ninth",
  ten: "tenth",
  eleven: "eleventh",
  twelve: "twelfth",
  thirteen: "thirteenth",
  fourteen: "fourteenth",
  fifteen: "fifteenth",
  sixteen: "sixteenth",
  seventeen: "seventeenth",
  eighteen: "eighteenth",
  nineteen: "nineteenth",
  twenty: "twentieth",
  thirty: "thirtieth",
  forty: "fortieth",
  fifty: "fiftieth",
  sixty: "sixtieth",
  seventy: "seventieth",
  eighty: "eightieth",
  ninety: "ninetieth",
  hundred: "hundredth",
  thousand: "thousandth",
  million: "millionth",
  billion: "billionth",
  trillion: "trillionth",
};

const UNIT_WORDS: Record<string, string> = {
  kg: "kilograms",
  kgs: "kilograms",
  kilo: "kilos",
  kilos: "kilos",
  kilogram: "kilograms",
  kilograms: "kilograms",
  km: "kilometers",
  kms: "kilometers",
  kilometer: "kilometers",
  kilometers: "kilometers",
  cm: "centimeters",
  centimeter: "centimeters",
  centimeters: "centimeters",
  mm: "millimeters",
  millimeter: "millimeters",
  millimeters: "millimeters",
  ha: "hectares",
  hectare: "hectares",
  hectares: "hectares",
  m: "meters",
  meter: "meters",
  meters: "meters",
  mi: "miles",
  mile: "miles",
  miles: "miles",
  mph: "miles per hour",
  second: "seconds",
  seconds: "seconds",
  minute: "minutes",
  minutes: "minutes",
  hour: "hours",
  hours: "hours",
};

const SINGULAR_UNITS: Record<string, string> = {
  kilograms: "kilogram",
  kilos: "kilo",
  kilometers: "kilometer",
  centimeters: "centimeter",
  millimeters: "millimeter",
  hectares: "hectare",
  meters: "meter",
  miles: "mile",
  "miles per hour": "mile per hour",
  seconds: "second",
  minutes: "minute",
  hours: "hour",
};

const ISO_DATE = /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g;
const DASH_DATE = /(?<![\d-])(\d{1,2})-(\d{1,2})-(\d{4})(?![\d-])/g;
const SLASH_DATE = /(?<![\d/])(\d{1,4})\/(\d{1,2})\/(\d{1,4})(?![\d/])/g;
const CLOCK_TIME =
  /(?<![\w:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s*m\.?)?(?![\w:])/gi;
const COMPACT_TIME = /(?<![\w])(\d{1,2})\s*([ap])\.?\s*m\.?(?![\w])/gi;
const FRACTION = /(?<![\w/])(\d{1,3})\s*\/\s*(\d{1,3})(?![\w/])/g;
const NUMBER_RANGE =
  /(?<![\w])((?:\d{1,3}(?:,\d{3})+|\d+))\s*[-–—]\s*((?:\d{1,3}(?:,\d{3})+|\d+))(?!\w)/g;
const CURRENCY =
  /(?<![\w])([₱$])\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?!\w)/g;
const NUMBER =
  /(?<![\w₱$])([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+))(?:\s*(percent|kilometers?|kilograms?|kilos?|centimeters?|millimeters?|hectares?|miles?|meters?|seconds?|minutes?|hours?|mph|mi|kg|kgs|km|kms|cm|mm|ha|st|nd|rd|th|[KMBT%]))?(?!\w)/gi;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const THOUSAND = BigInt(1000);

function withoutGrouping(value: string): string {
  return value.replace(/,/g, "");
}

function underThousand(value: number): string {
  if (value < 20) return SMALL_NUMBERS[value];
  if (value < 100) {
    const tens = TENS[Math.floor(value / 10)];
    const ones = value % 10;
    return ones ? `${tens}-${SMALL_NUMBERS[ones]}` : tens;
  }
  const hundreds = SMALL_NUMBERS[Math.floor(value / 100)];
  const remainder = value % 100;
  if (!remainder) return `${hundreds} hundred`;
  return `${hundreds} hundred ${underThousand(remainder)}`;
}

function integerToEnglishWords(value: bigint): string {
  if (value < ZERO) return `minus ${integerToEnglishWords(-value)}`;
  if (value === ZERO) return "zero";

  const groups: bigint[] = [];
  let remaining = value;
  while (remaining > ZERO) {
    groups.push(remaining % THOUSAND);
    remaining /= THOUSAND;
  }
  if (groups.length > SCALE_NAMES.length) return value.toString();

  return groups
    .map((group, index) => {
      if (group === ZERO) return "";
      const scale = SCALE_NAMES[index];
      return `${underThousand(Number(group))}${scale ? ` ${scale}` : ""}`;
    })
    .filter(Boolean)
    .reverse()
    .join(" ");
}

function integerToOrdinalWords(value: bigint): string {
  return integerToEnglishWords(value).replace(
    /([a-z]+)$/i,
    (word) => ORDINAL_WORDS[word.toLowerCase()] ?? word,
  );
}

function decimalToEnglishWords(value: string): string {
  const sign = value.startsWith("-")
    ? "minus "
    : value.startsWith("+")
      ? "plus "
      : "";
  const [wholeRaw, fractionRaw = ""] = value.replace(/^[+-]/, "").split(".");
  const whole = integerToEnglishWords(BigInt(withoutGrouping(wholeRaw || "0")));
  if (!fractionRaw) return `${sign}${whole}`;
  const fraction = fractionRaw
    .split("")
    .map((digit) => SMALL_NUMBERS[Number(digit)])
    .join(" ");
  return `${sign}${whole} point ${fraction}`;
}

function currencyToEnglishWords(symbol: string, value: string): string {
  const sign = value.startsWith("-")
    ? "minus "
    : value.startsWith("+")
      ? "plus "
      : "";
  const [wholeRaw, fractionRaw = ""] = value.replace(/^[+-]/, "").split(".");
  const whole = BigInt(withoutGrouping(wholeRaw || "0"));
  const minor = fractionRaw
    ? Number(fractionRaw.padEnd(2, "0").slice(0, 2))
    : 0;
  const majorSingular = symbol === "₱" ? "peso" : "dollar";
  const majorPlural = symbol === "₱" ? "pesos" : "dollars";
  const minorSingular = symbol === "₱" ? "centavo" : "cent";
  const minorPlural = symbol === "₱" ? "centavos" : "cents";

  if (whole === ZERO && minor > 0) {
    return `${sign}${minor} ${minor === 1 ? minorSingular : minorPlural}`;
  }
  const major = `${integerToEnglishWords(whole)} ${whole === ONE ? majorSingular : majorPlural}`;
  if (!minor) return `${sign}${major}`;
  return `${sign}${major} and ${minor} ${minor === 1 ? minorSingular : minorPlural}`;
}

function timeToEnglishWords(
  hour: number,
  minute: number,
  second: number | undefined,
  meridiem: string | undefined,
): string {
  if (
    minute === 0 &&
    !second &&
    ((meridiem === "am" && (hour === 0 || hour === 12)) ||
      (meridiem === "pm" && hour === 12) ||
      (!meridiem && hour === 0))
  ) {
    return meridiem === "pm" ? "noon" : "midnight";
  }

  const displayHour = meridiem ? hour % 12 || 12 : hour;
  const hourWords = underThousand(displayHour);
  const period = meridiem ? ` ${meridiem === "am" ? "A M" : "P M"}` : "";
  const seconds = second ? ` and ${underThousand(second)} ${second === 1 ? "second" : "seconds"}` : "";
  if (minute === 0) {
    return hour > 12 && !meridiem
      ? `${hourWords} hundred${seconds}`
      : `${hourWords} o'clock${seconds}${period}`;
  }
  const minuteWords =
    minute < 10
      ? `oh ${SMALL_NUMBERS[minute]}`
      : underThousand(minute);
  return `${hourWords} ${minuteWords}${seconds}${period}`;
}

function isValidDate(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1];
}

function dateToEnglishWords(year: number, month: number, day: number): string | null {
  if (!isValidDate(year, month, day)) return null;
  return `${MONTHS[month - 1]} ${integerToOrdinalWords(BigInt(day))}, ${integerToEnglishWords(BigInt(year))}`;
}

function fractionToEnglishWords(numerator: number, denominator: number): string {
  const count = integerToEnglishWords(BigInt(numerator));
  if (denominator === 2) {
    return `${count} ${numerator === 1 ? "half" : "halves"}`;
  }
  if (denominator === 4) {
    return `${count} ${numerator === 1 ? "quarter" : "quarters"}`;
  }
  const ordinal = integerToOrdinalWords(BigInt(denominator));
  return `${count} ${numerator === 1 ? ordinal : `${ordinal}s`}`;
}

function numericTokenToEnglishWords(value: string, suffix: string | undefined): string {
  const normalizedSuffix = suffix?.toLowerCase();
  if (normalizedSuffix && /^(st|nd|rd|th)$/.test(normalizedSuffix)) {
    return value.includes(".")
      ? `${value}${suffix}`
      : integerToOrdinalWords(BigInt(withoutGrouping(value)));
  }
  if (normalizedSuffix === "%" || normalizedSuffix === "percent") {
    return `${decimalToEnglishWords(value)} percent`;
  }
  if (suffix && (/^[KBT]$/i.test(suffix) || suffix === "M")) {
    const scales: Record<string, string> = {
      K: "thousand",
      M: "million",
      B: "billion",
      T: "trillion",
    };
    return `${decimalToEnglishWords(value)} ${scales[suffix.toUpperCase()]}`;
  }
  if (normalizedSuffix && UNIT_WORDS[normalizedSuffix]) {
    const plural = UNIT_WORDS[normalizedSuffix];
    const singular = SINGULAR_UNITS[plural];
    const numericValue = Number(withoutGrouping(value));
    const unit = singular && Math.abs(numericValue) === 1 ? singular : plural;
    return `${decimalToEnglishWords(value)} ${unit}`;
  }
  return decimalToEnglishWords(value);
}

// Azure's Filipino voices do not support inline language switching or English
// numeric say-as formats, so numerals must be written as English words.
export function verbalizeFilipinoNumbers(text: string): string {
  return text
    .replace(ISO_DATE, (match, year: string, month: string, day: string) =>
      dateToEnglishWords(Number(year), Number(month), Number(day)) ?? match,
    )
    .replace(DASH_DATE, (match, first: string, second: string, year: string) => {
      const a = Number(first);
      const b = Number(second);
      const formatted =
        a > 12 && b <= 12
          ? dateToEnglishWords(Number(year), b, a)
          : dateToEnglishWords(Number(year), a, b);
      return formatted ?? match;
    })
    .replace(SLASH_DATE, (match, first: string, second: string, year: string) => {
      const a = Number(first);
      const b = Number(second);
      const formatted =
        first.length === 4
          ? dateToEnglishWords(a, b, Number(year))
          : a > 12 && b <= 12
            ? dateToEnglishWords(Number(year), b, a)
            : dateToEnglishWords(Number(year), a, b);
      return formatted ?? match;
    })
    .replace(
      CLOCK_TIME,
      (match, hour: string, minute: string, second: string | undefined, meridiem: string | undefined) => {
        const h = Number(hour);
        const m = Number(minute);
        const s = second === undefined ? undefined : Number(second);
        if (h > 23 || m > 59 || (s !== undefined && s > 59)) return match;
        return timeToEnglishWords(
          h,
          m,
          s,
          meridiem ? `${meridiem.toLowerCase()}m` : undefined,
        );
      },
    )
    .replace(
      COMPACT_TIME,
      (match, hour: string, meridiem: string) => {
        const h = Number(hour);
        return h <= 23
          ? timeToEnglishWords(h, 0, undefined, `${meridiem.toLowerCase()}m`)
          : match;
      },
    )
    .replace(FRACTION, (match, numerator: string, denominator: string) => {
      const n = Number(numerator);
      const d = Number(denominator);
      return d > 0 ? fractionToEnglishWords(n, d) : match;
    })
    .replace(NUMBER_RANGE, (_match, start: string, end: string) =>
      `${integerToEnglishWords(BigInt(withoutGrouping(start)))} to ${integerToEnglishWords(BigInt(withoutGrouping(end)))}`,
    )
    .replace(CURRENCY, (_match, symbol: string, value: string) =>
      currencyToEnglishWords(symbol, value),
    )
    .replace(NUMBER, (_match, value: string, suffix: string | undefined) =>
      numericTokenToEnglishWords(value, suffix),
    );
}
