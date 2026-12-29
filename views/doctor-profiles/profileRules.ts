import type {
  CompanyShare,
  DoctorProfileFields,
  DoctorProfileRow,
  PracticeSite,
} from '@/api/doctorProfiles';

/**
 * The Doctor Information Gathering BRD, as the form needs it: the fixed
 * dropdown lists (BRD section 6), the field hints, and the field-level rules.
 *
 * Ported as-is from the Searle "One Force Doctors" app
 * (src/constants/masterData.ts, src/constants/doctorFieldHelp.ts,
 * src/utils/validation.ts) so a profile captured here reads exactly like one
 * captured there — both land in the same doctors_info table. Cities, hospitals
 * and pharma companies are NOT here: they come from /doctor-profiles/master.
 */

export const DOCTOR_SPECIALITIES = [
  'ANESTHESIA',
  'CARDIOLOGIST',
  'CHEST SPECIALIST',
  'DENTIST',
  'DERMATOLOGIST',
  'DIABETOLOGIST',
  'ENT SPECIALIST',
  'GASTROENTEROLOGIST',
  'GENERAL PRACTITIONER',
  'GYNECOLOGIST',
  'NEPHROLOGIST',
  'NEURO PHYSICIAN',
  'NEURO SURGEON',
  'ONCOLOGIST',
  'ORTHOPEDICIAN',
  'PAEDIATRICIAN',
  'PHYSICIAN',
  'PSYCHIATRIST',
  'SURGEON',
  'UROLOGIST',
];

/**
 * The Searle app's bundled city list — used only until /doctor-profiles/master
 * has been fetched once, so the city picker is never empty on a first launch
 * with no signal.
 */
export const FALLBACK_CITIES = [
  'Abbottabad', 'Bahawalpur', 'Faisalabad', 'Gujranwala', 'Hyderabad', 'Islamabad',
  'Karachi', 'Lahore', 'Mardan', 'Multan', 'Muzaffarabad', 'Peshawar', 'Quetta',
  'Rawalpindi', 'Sahiwal', 'Sargodha', 'Sialkot', 'Sukkur',
];

export const RELIGIONS = ['Muslim', 'Non-Muslim'];
export const GENDERS = ['Male', 'Female'];
export const DIGITAL_COMFORT_LEVELS = ['Low', 'Medium', 'High'];
/** No. Of Practice Locations: a select box of 1 to 5, starting at 1 (DINFO-BR-009). */
export const MIN_PRACTICE_LOCATIONS = 1;
export const MAX_PRACTICE_LOCATIONS = 5;
export const DEFAULT_PRACTICE_LOCATIONS = '1';
export const PRACTICE_LOCATION_OPTIONS = Array.from(
  { length: MAX_PRACTICE_LOCATIONS - MIN_PRACTICE_LOCATIONS + 1 },
  (_, index) => String(MIN_PRACTICE_LOCATIONS + index),
);
/** The last Hospital option; picking it asks for the hospital's name. */
export const OTHER_HOSPITAL = 'Others';

/**
 * "Other" / "Others" placeholders: the master list has an "Others" row for
 * most cities (and a stray "Other"), and older drafts saved "Other". All of
 * them mean OTHER_HOSPITAL, so the list shows one "Others" option.
 */
export const isOtherHospital = (name: string | null | undefined) =>
  /^\s*others?\s*$/i.test(String(name ?? ''));
export const PRACTICE_TYPES = ['Private', 'Hospital', 'Both'];
/** DINFO-BR-017: "Both" needs more than one practice location. */
export const PRACTICE_TYPE_BOTH = 'Both';
export const BOTH_NEEDS_LOCATIONS_MSG =
  'Both needs 2+ locations.';
/** True when "Both" may be chosen for this No. Of Practice Locations (DINFO-BR-017). */
export const canChooseBoth = (practiceLocations: string) =>
  isValidPracticeLocations(practiceLocations) && Number(practiceLocations) > 1;
export const ADOPTION_LEVELS = ['Early Adopter', 'Mid Adopter', 'Late Adopter'];
export const ACCESS_TYPES = ['Easy', 'Moderate', 'Restricted'];
export const INTERACTION_STYLES = ['Academic', 'Business', 'Relationship'];
export const RX_STATUSES = ['Frequent', 'Occasional', 'Non Prescriber'];
export const RX_PATTERNS = ['Generic', 'Specific'];
export const PHARMACY_OWNERSHIP = ['Yes', 'No'];
export const SESSION_TIMES = ['Morning', 'Evening'];
/**
 * OPD Timing is entered as a From and a To time, each picked from these
 * 30-minute steps (6:00 AM round the clock to 5:30 AM). It is saved as one
 * text, "9:00 AM - 12:30 PM", in the same column as before.
 */
export const OPD_TIMES = (() => {
  const times: string[] = [];
  for (let step = 0; step < 48; step += 1) {
    const minutes = (6 * 60 + step * 30) % (24 * 60);
    const hour24 = Math.floor(minutes / 60);
    const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
    times.push(`${hour12}:${String(minutes % 60).padStart(2, '0')} ${hour24 < 12 ? 'AM' : 'PM'}`);
  }
  return times;
})();
const OPD_SEPARATOR = ' - ';

/** "9 AM" or "9:00 am" → "9:00 AM", so older saved timings still show. */
function normalizeOpdTime(text: string): string {
  const match = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*$/i.exec(text);
  if (!match) return text.trim();
  return `${Number(match[1])}:${match[2] ?? '00'} ${match[3].toUpperCase()}M`;
}

/** A saved OPD Timing split into its From and To times ('' when missing). */
export function splitOpdTiming(value: string): { from: string; to: string } {
  const [from = '', to = ''] = (value || '').split(/\s*[-–]\s*/);
  return { from: from ? normalizeOpdTime(from) : '', to: to ? normalizeOpdTime(to) : '' };
}

/** From + To back into the saved text. Half-filled keeps the side picked. */
export function joinOpdTiming(from: string, to: string): string {
  if (!from && !to) return '';
  return `${from}${OPD_SEPARATOR}${to}`;
}

/** DINFO-BR-021: an OPD runs from 30 minutes to MAX_OPD_HOURS after its From time. */
export const MAX_OPD_HOURS = 9;

/** The To times allowed after `from`: 30 minutes up to MAX_OPD_HOURS later (past midnight wraps round). */
export function opdToOptions(from: string): string[] {
  const index = OPD_TIMES.indexOf(from);
  if (index < 0) return OPD_TIMES;
  return [...OPD_TIMES, ...OPD_TIMES].slice(index + 1, index + 1 + MAX_OPD_HOURS * 2);
}

/** Why an OPD Timing is refused, or null. Old free-text times off the list are left alone. */
export function opdTimingProblem(value: string): string | null {
  const { from, to } = splitOpdTiming(value);
  if (!from || !to) return 'Pick From and To.';
  if (from === to) return 'To must be after From.';
  if (!OPD_TIMES.includes(from) || !OPD_TIMES.includes(to)) return null;
  const allowed = opdToOptions(from);
  if (!allowed.includes(to)) {
    return `Max ${MAX_OPD_HOURS} hours.`;
  }
  return null;
}
export const APPOINTMENT_SYSTEMS = ['Manual', 'Computerized'];

/** 30-minute visiting windows round the clock, starting at 9:00 AM. */
export const BEST_VISITING_TIMES = (() => {
  const DAY = 24 * 60;
  const START = 9 * 60;
  const formatClock = (totalMinutes: number) => {
    const normalized = ((totalMinutes % DAY) + DAY) % DAY;
    const hour24 = Math.floor(normalized / 60);
    const minute = normalized % 60;
    const period = hour24 < 12 ? 'AM' : 'PM';
    const hour12 = hour24 === 0 ? 12 : hour24 > 12 ? hour24 - 12 : hour24;
    return `${hour12}:${String(minute).padStart(2, '0')} ${period}`;
  };

  const slots: string[] = [];
  for (let offset = 0; offset < DAY; offset += 30) {
    const start = (START + offset) % DAY;
    slots.push(`${formatClock(start)}–${formatClock(start + 30)}`);
  }
  return slots;
})();

/** Short hints under the labels that aren't self-explanatory. */
export const FIELD_HELP = {
  digitalComfortLevel: 'Comfort with apps, WhatsApp, and e‑detailing.',
  innovationAdoption: 'How quickly doctor adopts new medicines.',
  accessType: 'How easy it is to meet this doctor.',
  preferredInteractionStyle: 'Preferred engagement with field force.',
  rxStatus: 'How often doctor prescribes TSCL.',
  rxPatterns: 'Usually written by generic or brand?',
  pharmacyOwnership: 'Owns or co-owns a pharmacy?',
  practiceType: 'Main practice setting.',
  practiceLocations: 'The next step asks for the details of each location.',
  bestVisitingTime: 'Best time for a field visit at this practice.',
  appointmentSystem: 'Manual booking or a computerized appointment system.',
  session: 'Whether the session is mainly morning or evening.',
  hospital: 'Full name only — no short forms (e.g. AKUH).',
} as const;

/** The six steps, in the Searle app's order, with its step copy. */
export const STEPS = [
  {
    id: 'pmdc',
    title: 'PMDC Verification',
    description: "Verify the registration number to auto-fill the practitioner's identity.",
  },
  {
    id: 'personal',
    title: 'Personal Information',
    description: 'Personal and contact details of the practitioner.',
  },
  {
    id: 'professional',
    title: 'Professional Information',
    description: 'Number of practice locations and practice type.',
  },
  {
    id: 'practice',
    title: 'Practice Locations',
    description: 'The details of every practice location, one card each.',
  },
  {
    id: 'commercial',
    title: 'Commercial & Accessibility',
    description: 'Prescribing behavior, innovation adoption and access.',
  },
  {
    id: 'review',
    title: 'Review & Submit',
    description: 'Confirm the practitioner profile before saving.',
  },
] as const;

/** Shown on the PMDC step, where the banner isn't (Searle's copy). */
export const PMDC_STEP_HINT =
  'Registration details loaded from your assigned list. Review and continue.';

export type StepId = (typeof STEPS)[number]['id'];

/** One practice location's fields, in Searle's order (DINFO-FR-011). */
export const SITE_FIELDS = [
  'speciality', 'city', 'hospital', 'session', 'fee', 'avgTime', 'patientsPerDay',
  'opdTiming', 'opdDays', 'bestVisitingTime', 'appointmentSystem',
] as const satisfies readonly (keyof PracticeSite)[];

export type SiteField = (typeof SITE_FIELDS)[number];

/** The form/error key of one location's field: `practiceSites.<index>.<field>`. */
export const siteKey = (index: number, field: SiteField) => `practiceSites.${index}.${field}`;

/** The location index a `practiceSites.<index>.<field>` key belongs to, else null. */
export const siteIndexOf = (key: string) => {
  const match = /^practiceSites\.(\d+)\./.exec(key);
  return match ? Number(match[1]) : null;
};

/**
 * Which fields each step owns — errors are only shown for the current step.
 * The practice step's fields depend on the number of locations: see
 * siteFieldKeys.
 */
export const STEP_FIELDS: Record<StepId, string[]> = {
  pmdc: ['pmdcNumber', 'visitingCardUrl'],
  personal: ['religion', 'age', 'gender', 'cellNo', 'whatsappNo', 'digitalComfortLevel'],
  professional: ['practiceLocations', 'practiceType'],
  practice: [],
  commercial: [
    'innovationAdoption', 'accessType', 'preferredInteractionStyle', 'rxStatus',
    'rxPatterns', 'pharmacyOwnership', 'otherCompanyPrescribers',
  ],
  review: [],
};

/** Every field key of the first `count` locations, location by location. */
export const siteFieldKeys = (count: number) =>
  Array.from({ length: count }, (_, index) => SITE_FIELDS.map((field) => siteKey(index, field))).flat();

export const EMPTY_SITE: PracticeSite = {
  speciality: '', city: '', hospital: '', session: '', fee: '', avgTime: '',
  patientsPerDay: '', opdTiming: '', opdDays: '', bestVisitingTime: '', appointmentSystem: '',
};

/** OPD Days: the weekdays a doctor sits at a location, tapped as pills (any number). */
export const OPD_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** The saved "Mon,Tue,Thu" as a list of days. */
export const splitOpdDays = (value?: string | null) =>
  String(value ?? '')
    .split(',')
    .map((day) => day.trim())
    .filter((day): day is (typeof OPD_DAYS)[number] => (OPD_DAYS as readonly string[]).includes(day));

/** Turns one day on or off, keeping the week order. */
export const toggleOpdDay = (value: string, day: string) => {
  const days = new Set<string>(splitOpdDays(value));
  if (days.has(day)) days.delete(day);
  else days.add(day);
  return OPD_DAYS.filter((entry) => days.has(entry)).join(',');
};

/**
 * A location's OPD hours as minutes from the 6:00 AM start of the picker's day
 * (so 5:30 AM the next morning sorts last), or null while From/To is missing.
 */
function opdRange(site: PracticeSite): [number, number] | null {
  const { from, to } = splitOpdTiming(site.opdTiming);
  const at = (time: string) => {
    const match = /^(\d{1,2}):(\d{2}) ([AP])M$/.exec(time);
    if (!match) return null;
    const minutes = ((Number(match[1]) % 12) + (match[3] === 'P' ? 12 : 0)) * 60 + Number(match[2]);
    return (minutes - 6 * 60 + 24 * 60) % (24 * 60);
  };
  const start = at(from);
  const end = at(to);
  return start != null && end != null && end > start ? [start, end] : null;
}

/**
 * DINFO-BR-018: a doctor can't be at two locations at once. A day is taken for
 * location `index` when another location already has that day and its OPD
 * hours overlap this one's. Mornings at one place and evenings at another on
 * the same day are fine. Map(day → the location label that holds it).
 */
export function takenOpdDays(sites: PracticeSite[], index: number): Map<string, string> {
  const taken = new Map<string, string>();
  const mine = sites[index] ? opdRange(sites[index]) : null;
  if (!mine) return taken;
  sites.forEach((other, otherIndex) => {
    if (otherIndex === index) return;
    const theirs = opdRange(other);
    if (!theirs || theirs[0] >= mine[1] || mine[0] >= theirs[1]) return;
    for (const day of splitOpdDays(other.opdDays)) if (!taken.has(day)) taken.set(day, siteLabel(otherIndex));
  });
  return taken;
}

/**
 * DINFO-BR-018, checked on Next: hours changed after the days were picked can
 * still leave two locations on the same day at the same time. Reported on the
 * later location's OPD Days.
 */
export function opdDayClashes(sites: PracticeSite[]): Record<string, string> {
  const errors: Record<string, string> = {};
  sites.forEach((site, index) => {
    const earlier = takenOpdDays(sites.slice(0, index + 1), index);
    const clash = splitOpdDays(site.opdDays).filter((day) => earlier.has(day));
    if (clash.length) {
      errors[siteKey(index, 'opdDays')] =
        `${clash.join(', ')} taken at ${earlier.get(clash[0])}.`;
    }
  });
  return errors;
}

/** Mobile numbers are stored the Searle way: 11 digits starting 03. */
export const PK_MOBILE_PREFIX = '03';

export const EMPTY_PROFILE: DoctorProfileFields = {
  pmdcNumber: '', pmdcStatus: '', doctorName: '', fatherName: '', issueDate: '',
  religion: '', age: '', gender: '', cellNo: PK_MOBILE_PREFIX, whatsappNo: PK_MOBILE_PREFIX,
  digitalComfortLevel: '',
  primarySpeciality: '', secondarySpeciality: '', practiceLocations: DEFAULT_PRACTICE_LOCATIONS, practiceType: '',
  innovationAdoption: '', accessType: '', preferredInteractionStyle: '', rxStatus: '',
  rxPatterns: '', pharmacyOwnership: '',
  otherCompanyPrescribers: [],
  visitingCardUrl: '',
  primaryHospital: '', primaryCity: '', primarySession: '', primaryFee: '', primaryAvgTime: '',
  primaryPatientsPerDay: '', primaryOpdTiming: '', primaryBestVisitingTime: '',
  primaryAppointmentSystem: '',
  secondaryHospital: '', secondaryCity: '', secondarySession: '', secondaryFee: '',
  secondaryAvgTime: '', secondaryPatientsPerDay: '', secondaryOpdTiming: '',
  secondaryBestVisitingTime: '', secondaryAppointmentSystem: '',
  practiceSites: [EMPTY_SITE],
};

/** Per the BRD the name always carries "DR." (DOC-BR-007). */
export function formatDoctorName(name: unknown): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return '';
  const withoutPrefix = trimmed.replace(/^(dr\.?)\s+/i, '').trim();
  return withoutPrefix ? `DR. ${withoutPrefix}` : '';
}

/** Master status → Active / Inactive, as the server maps it (DOC-BR-008). */
export function normalizePmdcStatus(raw: unknown): string {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) return '';
  return value === 'Y' || value === 'ACTIVE' ? 'Active' : 'Inactive';
}

const digitsOnly = (value: string) => value.replace(/\D/g, '');

/** Pakistan mobile as typed: always starts with 03, at most 11 digits. */
export function formatPkMobile(raw: string): string {
  let digits = digitsOnly(raw);
  if (!digits.length) return PK_MOBILE_PREFIX;
  if (!digits.startsWith('03')) {
    if (digits.startsWith('3')) digits = `0${digits}`;
    else if (digits.startsWith('0')) digits = `03${digits.slice(1)}`;
    else digits = `03${digits}`;
  }
  return digits.slice(0, 11);
}

/** A practice-location count that is a whole number from 1 to 5 (DINFO-BR-009). */
export const isValidPracticeLocations = (value: string) =>
  /^\d+$/.test(value) &&
  Number(value) >= MIN_PRACTICE_LOCATIONS &&
  Number(value) <= MAX_PRACTICE_LOCATIONS;

/**
 * DINFO-BR-009: a count above 5 from a draft saved before the select box
 * (when up to 10 could be typed) becomes 5. The locations beyond 5 stay in the
 * draft, hidden (DINFO-BR-011).
 */
export const capPracticeLocations = (value: string) =>
  /^\d+$/.test(value) && Number(value) > MAX_PRACTICE_LOCATIONS
    ? String(MAX_PRACTICE_LOCATIONS)
    : value;

/**
 * DINFO-BR-014: a practice location's name — "Primary", "Secondary", then
 * "Location 3", "Location 4", … (index is 0-based).
 */
export const siteLabel = (index: number) =>
  index === 0 ? 'Primary' : index === 1 ? 'Secondary' : `Location ${index + 1}`;

/**
 * N, the number of locations Step 4 shows (DINFO-FR-011). At least 1, so
 * the Primary location always exists, also while Step 3 holds an invalid count.
 */
export const practiceLocationCount = (practiceLocations: string) =>
  isValidPracticeLocations(practiceLocations) ? Number(practiceLocations) : 1;

/**
 * The locations that are shown, validated and sent: the first N, padded with
 * empty ones. Locations kept beyond N stay in the form, hidden (DINFO-BR-011).
 */
export const visibleSites = (form: Pick<DoctorProfileFields, 'practiceLocations' | 'practiceSites'>) =>
  Array.from(
    { length: practiceLocationCount(form.practiceLocations) },
    (_, index) => form.practiceSites?.[index] ?? EMPTY_SITE,
  );

const flatSite = (row: Record<string, unknown>, side: 'primary' | 'secondary'): PracticeSite => {
  const site = { ...EMPTY_SITE };
  for (const field of SITE_FIELDS) {
    const value = row[`${side}${field.charAt(0).toUpperCase()}${field.slice(1)}`];
    site[field] = value == null ? '' : String(value);
  }
  return site;
};

/**
 * A profile's locations (DINFO-FR-012, DINFO-DATA-004): its `practiceSites`,
 * or — for a draft, queued profile or server row from before this change, or
 * from the Searle app — its primary practice, plus the secondary one when
 * there are 2 or more locations or any secondary field is filled.
 */
export function sitesOf(row: Partial<DoctorProfileFields> | DoctorProfileRow): PracticeSite[] {
  const sites = (row as { practiceSites?: unknown }).practiceSites;
  if (Array.isArray(sites) && sites.length) {
    return sites.map((site) => {
      const clean = { ...EMPTY_SITE };
      for (const field of SITE_FIELDS) {
        const value = (site as Record<string, unknown>)?.[field];
        clean[field] = value == null ? '' : String(value);
      }
      return clean;
    });
  }
  const flat = row as Record<string, unknown>;
  const primary = flatSite(flat, 'primary');
  const secondary = flatSite(flat, 'secondary');
  const count = Number(String(flat.practiceLocations ?? '').trim());
  const hasSecondary = count >= 2 || SITE_FIELDS.some((field) => secondary[field].trim());
  return hasSecondary ? [primary, secondary] : [primary];
}

/**
 * DINFO-FR-012: average time as shown — "{n} min". A value in the admin
 * console's older "{n} Mins" form ("15 Mins") shows as "15 min"; any other
 * text is shown as it is; blank stays blank.
 */
export function formatAvgTime(value: string): string {
  const text = String(value ?? '').trim();
  const minutes = /^(\d+)\s*(mins?\.?)?$/i.exec(text);
  return minutes ? `${minutes[1]} min` : text;
}

const siteKeyPart = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

const isRequired = (value?: string | null) => String(value ?? '').trim().length > 0;
/** PMDC numbers look like "1478-S": 3-20 letters, digits and dashes. */
export const isPmdc = (value: string) => /^[A-Za-z0-9-]{3,20}$/.test(value);
const isNonNegativeNumeric = (value: string) =>
  /^\d+(\.\d+)?$/.test(value) && Number(value) >= 0;

const REQUIRED_MSG = 'Required.';

/** Validate the whole profile against the BRD's field-level rules. */
/** DINFO-BR-020: a doctor's age is a whole number from 20 to 95. */
export const MIN_DOCTOR_AGE = 20;
export const MAX_DOCTOR_AGE = 95;
export function ageProblem(value: string): string | null {
  const text = (value ?? '').trim();
  const age = Number(text);
  if (!/^\d+$/.test(text) || age < MIN_DOCTOR_AGE || age > MAX_DOCTOR_AGE) {
    return `Age must be ${MIN_DOCTOR_AGE}–${MAX_DOCTOR_AGE}.`;
  }
  return null;
}

/**
 * DINFO-BR-020: a Pakistan mobile number — 11 digits, 030–035 — that is not made up.
 * Made up = the 9 digits after "03" use only one or two different digits
 * (03333333333, 03232323232), repeat a block of up to 4 digits (03432432432,
 * 03123412341), or the last 7 repeat a block of up to 3 digits (03451231231)
 * or run in order (1234567, 7654321).
 */
export function phoneProblem(value: string): string | null {
  const digits = (value ?? '').replace(/\D/g, '');
  if (digits.length !== 11) return 'Must be 11 digits.';
  if (!/^03[0-5]/.test(digits)) return 'Must start with 030–035.';
  const rest = digits.slice(2);
  const last7 = digits.slice(4);
  const steps = [...last7].slice(1).map((d, i) => Number(d) - Number(last7[i]));
  const inOrder = steps.every((s) => s === 1) || steps.every((s) => s === -1);
  // True when every digit equals the one `period` places before it.
  const repeats = (text: string, period: number) =>
    [...text].every((digit, i) => i < period || digit === text[i - period]);
  const blockRepeat =
    [1, 2, 3, 4].some((p) => repeats(rest, p)) || [1, 2, 3].some((p) => repeats(last7, p));
  if (new Set(rest).size <= 2 || blockRepeat || inOrder) {
    return 'Invalid number.';
  }
  return null;
}

export function validateProfile(form: DoctorProfileFields): Record<string, string> {
  const errors: Record<string, string> = {};
  const req = (key: keyof DoctorProfileFields) => {
    if (!isRequired(form[key] as string)) errors[key] = REQUIRED_MSG;
  };

  // The PMDC lookup must have completed before anything else counts.
  if (!isRequired(form.doctorName)) {
    errors.pmdcNumber =
      'Verify the PMDC number first.';
  } else if (!isPmdc(form.pmdcNumber || '')) {
    errors.pmdcNumber = 'Invalid PMDC number.';
  }

  req('visitingCardUrl');

  (
    [
      'religion', 'gender', 'digitalComfortLevel', 'practiceLocations',
      'practiceType', 'innovationAdoption', 'accessType', 'preferredInteractionStyle',
      'rxStatus', 'rxPatterns', 'pharmacyOwnership',
    ] as const
  ).forEach(req);

  // DINFO-BR-009
  if (isRequired(form.practiceLocations) && !isValidPracticeLocations(form.practiceLocations)) {
    errors.practiceLocations = `Pick ${MIN_PRACTICE_LOCATIONS}–${MAX_PRACTICE_LOCATIONS}.`;
  }
  // DINFO-BR-017
  if (form.practiceType === PRACTICE_TYPE_BOTH && !canChooseBoth(form.practiceLocations)) {
    errors.practiceType = BOTH_NEEDS_LOCATIONS_MSG;
  }
  // DINFO-BR-020
  const ageError = ageProblem(form.age || '');
  if (!isRequired(form.age)) errors.age = REQUIRED_MSG;
  else if (ageError) errors.age = ageError;
  const cellError = phoneProblem(form.cellNo || '');
  if (!isRequired(form.cellNo) || digitsOnly(form.cellNo || '') === PK_MOBILE_PREFIX) errors.cellNo = REQUIRED_MSG;
  else if (cellError) errors.cellNo = cellError;
  const whatsappError = phoneProblem(form.whatsappNo || '');
  if (!isRequired(form.whatsappNo) || digitsOnly(form.whatsappNo || '') === PK_MOBILE_PREFIX) errors.whatsappNo = REQUIRED_MSG;
  else if (whatsappError) errors.whatsappNo = whatsappError;
  const shareError = validateShares(form.otherCompanyPrescribers);
  if (shareError) errors.otherCompanyPrescribers = shareError;

  Object.assign(errors, validateSites(visibleSites(form)));
  return errors;
}

/**
 * DINFO-BR-010: every shown location needs the primary practice's fields.
 * DINFO-BR-013: no speciality twice at one hospital (same city), checked on
 * the later location. Keys are siteKey(index, field).
 */
/**
 * DINFO-BR-022: what a location's numbers may be (prod, 2026-12-29: median fee Rs 500,
 * 99% at or under Rs 4,500; median 10 min and 28 patients a day).
 */
export const SITE_NUMBER_LIMITS = {
  fee: { min: 100, max: 20000, message: 'Rs 100–20,000.' },
  avgTime: { min: 1, max: 150, message: '1–150 min.' },
  patientsPerDay: { min: 1, max: 300, message: '1–300.' },
} as const;

/** "Numbers only." / "Minutes only." for a non-number, the range message when outside it, else null. */
function siteNumberProblem(field: keyof typeof SITE_NUMBER_LIMITS, value: string): string | null {
  if (!isNonNegativeNumeric(value)) return field === 'avgTime' ? 'Minutes only.' : 'Numbers only.';
  const { min, max, message } = SITE_NUMBER_LIMITS[field];
  const number = Number(value);
  return number < min || number > max ? message : null;
}

export function validateSites(sites: PracticeSite[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const required: SiteField[] = [
    'speciality', 'city', 'hospital', 'session', 'fee', 'avgTime', 'patientsPerDay', 'opdTiming', 'opdDays',
    'bestVisitingTime', 'appointmentSystem',
  ];

  sites.forEach((site, index) => {
    for (const field of required) {
      if (!isRequired(site[field])) errors[siteKey(index, field)] = REQUIRED_MSG;
    }
    if (isOtherHospital(site.hospital)) {
      errors[siteKey(index, 'hospital')] = 'Enter hospital name.';
    }
    if (isRequired(site.opdTiming)) {
      const opdError = opdTimingProblem(site.opdTiming);
      if (opdError) errors[siteKey(index, 'opdTiming')] = opdError;
    }
    // An empty field already says "Required."; the checks are for typed values (DINFO-BR-022).
    for (const field of ['fee', 'avgTime', 'patientsPerDay'] as const) {
      const problem = isRequired(site[field]) ? siteNumberProblem(field, site[field]) : null;
      if (problem) errors[siteKey(index, field)] = problem;
    }
  });
  return { ...opdDayClashes(sites), ...errors, ...siteClashes(sites) };
}

/**
 * DINFO-BR-013: specialities a doctor can really hold together. One doctor may sit at
 * the same hospital in the Morning with one and in the Evening with a related
 * one (a Physician who runs a diabetes clinic in the evening); unrelated ones
 * (Cardiologist + Dentist) are a mistake. A speciality may be in more than one
 * family; one in none (Dentist, Dermatologist, Psychiatrist…) is related only
 * to itself. Names are matched case-insensitively.
 */
export const SPECIALITY_FAMILIES: string[][] = [
  // Medicine and its sub-specialities
  ['physician', 'family physician', 'general practitioner', 'rmo', 'emergency physician', 'diabetologist',
    'endocrinologist', 'gastro', 'gastroenterologist', 'hepatologist', 'cardiologist', 'pulmonologist',
    'chest specialist', 'rheumatology', 'nephrologist', 'hematologist', 'geriatrician', 'critical care specialist',
    'infectious disease specialist', 'allergist / immunologist', 'neuro', 'neuro physician', 'oncologist',
    'nutritionist / dietitian'],
  // Surgery and its branches
  ['surgeon', 'cardiac surgeon', 'neuro surgeon', 'urologist', 'plastic surgeon', 'pediatric surgeon',
    'vascular surgeon', 'orthopaedics', 'orthopedician', 'ent specialist'],
  // Children
  ['paediatrician', 'neonatologist', 'pediatric surgeon'],
  // Anaesthesia, pain and critical care
  ['anesthesia', 'pain specialist', 'critical care specialist'],
  // Bones and pain
  ['orthopaedics', 'orthopedician', 'pain specialist'],
];

const specialityKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** True when two specialities are the same or in one family (SPECIALITY_FAMILIES). */
export function relatedSpecialities(a: string, b: string): boolean {
  const x = specialityKey(a);
  const y = specialityKey(b);
  if (x === y) return true;
  return SPECIALITY_FAMILIES.some((family) => family.includes(x) && family.includes(y));
}

/**
 * DINFO-BR-013: two locations at the same hospital (same city). Real life decides:
 *  - an unrelated speciality is refused, on the later location's Speciality;
 *  - the same session (Morning + Morning) is refused, on its Session — a
 *    doctor sits at one hospital once per session;
 *  - the other session with the same or a related speciality is fine.
 * The session message ends with the earlier location's name, e.g. "(Primary)."
 */
export function siteClashes(sites: PracticeSite[]): Record<string, string> {
  const errors: Record<string, string> = {};
  sites.forEach((site, index) => {
    if (!isRequired(site.city) || !isRequired(site.hospital)) return;
    for (let first = 0; first < index; first += 1) {
      const other = sites[first];
      if (!isRequired(other.city) || !isRequired(other.hospital)) continue;
      if (siteKeyPart(other.city) !== siteKeyPart(site.city)) continue;
      if (siteKeyPart(other.hospital) !== siteKeyPart(site.hospital)) continue;
      if (
        isRequired(site.speciality) &&
        isRequired(other.speciality) &&
        !relatedSpecialities(site.speciality, other.speciality)
      ) {
        errors[siteKey(index, 'speciality')] =
          `${site.speciality} isn't related to ${other.speciality}.`;
        break;
      }
      if (isRequired(site.session) && site.session === other.session) {
        errors[siteKey(index, 'session')] =
          `${site.session} already on ${siteLabel(first)}.`;
        break;
      }
    }
  });
  return errors;
}

/**
 * DINFO-DATA-003: what is sent for the locations — practiceSites (the first N,
 * hospital names trimmed), practiceLocations = N, and primary* / secondary*
 * mirroring locations 1 and 2 for a backend without practiceSites.
 */
export function sitesPayload(form: DoctorProfileFields) {
  const sites = visibleSites(form).map((site) => ({
    ...site,
    hospital: site.hospital.trim().replace(/\s+/g, ' '),
  }));
  const mirror: Record<string, string> = {};
  for (const field of SITE_FIELDS) {
    const suffix = `${field.charAt(0).toUpperCase()}${field.slice(1)}`;
    mirror[`primary${suffix}`] = sites[0]?.[field] ?? '';
    mirror[`secondary${suffix}`] = sites[1]?.[field] ?? '';
  }
  return {
    ...(mirror as Pick<
      DoctorProfileFields,
      Extract<keyof DoctorProfileFields, `primary${string}` | `secondary${string}`>
    >),
    practiceLocations: String(sites.length),
    practiceSites: sites,
  };
}

/** The rows the rep actually filled in — blank placeholder rows dropped. */
export function filledShares(shares: CompanyShare[]): CompanyShare[] {
  return (shares ?? []).filter(
    (row) => (row?.company || '').trim() || Number(row?.percent) > 0,
  );
}

/** At least one company, each named once with a share > 0, totalling 100%. */
function validateShares(shares: CompanyShare[]): string | null {
  const filled = filledShares(shares);
  if (!filled.length) return 'Add at least one company.';

  const names = filled.map((row) => (row.company || '').trim()).filter(Boolean);
  if (names.length !== filled.length) return 'Pick a company for each row.';
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
    return 'Company repeated.';
  }
  if (filled.some((row) => !(Number(row.percent) > 0))) {
    return '% must be above 0.';
  }
  const total = filled.reduce((sum, row) => sum + (Number(row.percent) || 0), 0);
  if (total !== 100) return `Total must be 100% (now ${total}%).`;
  return null;
}
