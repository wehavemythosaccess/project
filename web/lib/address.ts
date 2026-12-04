import { DEFAULT_COUNTRY, isCountry } from "./countries";

// Saved delivery addresses and the company details, with the validation the account form and the
// account API share. No server imports: the client bundles this too.

export interface Address {
  id: string;
  /** The customer's own name for it, e.g. "Lab" or "Warehouse". */
  label: string;
  /** Recipient on the parcel. */
  contact: string;
  phone: string;
  address1: string;
  address2: string;
  postalCode: string;
  city: string;
  country: string;
  isDefault: boolean;
}

export type AddressInput = Omit<Address, "id" | "isDefault">;
export type AddressField = keyof AddressInput;

export const EMPTY_ADDRESS: AddressInput = {
  label: "", contact: "", phone: "", address1: "", address2: "", postalCode: "", city: "", country: DEFAULT_COUNTRY,
};

/** Longest value the database keeps per field; the inputs carry the same maxLength. */
export const MAX: Record<AddressField | "company" | "vatId", number> = {
  label: 40, contact: 120, phone: 25, address1: 160, address2: 160, postalCode: 12, city: 80, country: 2,
  company: 120, vatId: 16,
};

export type Errors<K extends string> = Partial<Record<K, string>>;

const PHONE = /^\+?[0-9 ()./-]+$/;
const POSTAL = /^[A-Za-z0-9][A-Za-z0-9 -]*$/;
const VAT = /^[A-Z]{2}[A-Z0-9]{2,14}$/;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

/** Cleans a submitted address and lists what is wrong with it; empty errors means it can be saved. */
export function checkAddress(raw: unknown): { address: AddressInput; errors: Errors<AddressField> } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const address = { ...EMPTY_ADDRESS };
  for (const key of Object.keys(EMPTY_ADDRESS) as AddressField[]) address[key] = text(r[key], MAX[key]);
  address.country = address.country.toUpperCase();
  address.postalCode = address.postalCode.toUpperCase();

  const errors: Errors<AddressField> = {};
  if (!address.contact) errors.contact = "Required: who receives the parcel.";
  if (address.phone) {
    const digits = address.phone.replace(/\D/g, "").length;
    if (!PHONE.test(address.phone) || digits < 6 || digits > 15) errors.phone = "Digits, spaces and + ( ) - / only, 6 to 15 digits.";
  }
  if (!address.address1) errors.address1 = "Required.";
  if (!address.postalCode) errors.postalCode = "Required.";
  else if (!POSTAL.test(address.postalCode)) errors.postalCode = "Letters, digits, spaces and - only.";
  if (!address.city) errors.city = "Required.";
  if (!isCountry(address.country)) errors.country = "Pick a country.";
  return { address, errors };
}

export interface Company {
  company: string;
  vatId: string;
}

/** Cleans the company details; the VAT id loses spaces, dots and dashes and must start with a country code. */
export function checkCompany(raw: unknown): { company: Company; errors: Errors<keyof Company> } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const company: Company = {
    company: text(r.company, MAX.company),
    vatId: text(r.vatId, 40).toUpperCase().replace(/[\s.-]/g, "").slice(0, MAX.vatId),
  };
  const errors: Errors<keyof Company> = {};
  if (company.vatId && !VAT.test(company.vatId)) errors.vatId = "Country code and number, e.g. DE123456789.";
  if (company.vatId && !company.company) errors.company = "Needed with a VAT id.";
  return { company, errors };
}

export const hasErrors = (errors: object) => Object.keys(errors).length > 0;
