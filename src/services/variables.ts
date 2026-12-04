import { randomBytes, randomUUID } from 'crypto';

/**
 * `{{variable}}` substitution and the dynamic variables (`{{$guid}}`,
 * `{{$randomEmail}}`, ...). Shared by the extension host and the script worker.
 */

const VARIABLE_PATTERN = /\{\{([^{}]+)\}\}/g;

export interface ReplaceResult {
  text: string;
  /** Names that had no value. They are replaced by an empty string. */
  missing: string[];
}

/** Replaces every `{{name}}` using `lookup`; names starting with `$` are dynamic variables. */
export function replaceVariables(text: string, lookup: (name: string) => unknown): ReplaceResult {
  const missing = new Set<string>();
  const replaced = String(text ?? '').replace(VARIABLE_PATTERN, (_match, rawName: string) => {
    const name = rawName.trim();
    let value = lookup(name);
    if (value === undefined && name.startsWith('$')) {
      value = resolveDynamicVariable(name);
    }
    if (value === undefined) {
      missing.add(name);
      return '';
    }
    return stringifyVariable(value);
  });
  return { text: replaced, missing: Array.from(missing) };
}

/** Lists the distinct `{{variable}}` names used in a piece of text. */
export function extractVariableNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of String(text ?? '').matchAll(VARIABLE_PATTERN)) {
    names.add(match[1].trim());
  }
  return Array.from(names);
}

/** How a variable value is written into a request or an environment file. */
export function stringifyVariable(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

// ------------------------------------------------------------ dynamic data --

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
const int = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;
const hex = (length: number) => randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
const digits = (length: number) => Array.from({ length }, () => int(0, 9)).join('');
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const words = (count: number) => Array.from({ length: count }, () => pick(LOREM)).join(' ');
const sentence = () => `${capitalize(words(int(5, 10)))}.`;
const paragraph = () => Array.from({ length: int(3, 5) }, sentence).join(' ');
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const dateOffset = (minDays: number, maxDays: number) => new Date(Date.now() + int(minDays * 86400, maxDays * 86400) * 1000);

const FIRST_NAMES = ['Ada', 'Alan', 'Grace', 'Linus', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Radia', 'Tim', 'Shafi', 'Donald', 'Frances', 'John', 'Katherine', 'Guido', 'Noa', 'Daniel', 'Maya', 'Omer'] as const;
const LAST_NAMES = ['Lovelace', 'Turing', 'Hopper', 'Torvalds', 'Hamilton', 'Ritchie', 'Liskov', 'Thompson', 'Perlman', 'Berners-Lee', 'Goldwasser', 'Knuth', 'Allen', 'Backus', 'Johnson', 'Cohen', 'Levi', 'Mizrahi', 'Peretz', 'Friedman'] as const;
const NAME_PREFIXES = ['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.'] as const;
const NAME_SUFFIXES = ['Jr.', 'Sr.', 'II', 'III', 'PhD', 'MD'] as const;
const JOB_DESCRIPTORS = ['Lead', 'Senior', 'Principal', 'Chief', 'Regional', 'Global', 'Junior', 'Staff'] as const;
const JOB_AREAS = ['Solutions', 'Program', 'Brand', 'Security', 'Research', 'Marketing', 'Data', 'Quality', 'Infrastructure', 'Accounts'] as const;
const JOB_TYPES = ['Engineer', 'Manager', 'Analyst', 'Designer', 'Developer', 'Consultant', 'Architect', 'Coordinator', 'Specialist', 'Director'] as const;
const CITIES = ['Tel Aviv', 'Haifa', 'Jerusalem', 'London', 'Berlin', 'Paris', 'New York', 'Tokyo', 'Toronto', 'Sydney', 'Madrid', 'Rome', 'Amsterdam', 'Lisbon', 'Dublin'] as const;
const STREETS = ['Oak', 'Maple', 'Cedar', 'Pine', 'Elm', 'Herzl', 'Rothschild', 'Baker', 'Park', 'Lake', 'Hill', 'Sunset', 'River', 'Garden', 'Station'] as const;
const STREET_SUFFIXES = ['Street', 'Avenue', 'Road', 'Lane', 'Boulevard', 'Drive', 'Way'] as const;
const COUNTRIES = [['Israel', 'IL'], ['United States', 'US'], ['United Kingdom', 'GB'], ['Germany', 'DE'], ['France', 'FR'], ['Japan', 'JP'], ['Canada', 'CA'], ['Australia', 'AU'], ['Spain', 'ES'], ['Italy', 'IT'], ['Netherlands', 'NL'], ['Brazil', 'BR']] as const;
const DOMAIN_WORDS = ['example', 'acme', 'globex', 'initech', 'umbrella', 'hooli', 'stark', 'wayne', 'wonka', 'cyberdyne'] as const;
const DOMAIN_SUFFIXES = ['com', 'net', 'org', 'io', 'dev', 'co', 'info'] as const;
const EXAMPLE_DOMAINS = ['example.com', 'example.net', 'example.org'] as const;
const PROTOCOLS = ['http', 'https'] as const;
const COLORS = ['red', 'green', 'blue', 'yellow', 'purple', 'orange', 'teal', 'pink', 'black', 'white', 'grey', 'turquoise', 'maroon', 'olive'] as const;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
const COMPANY_SUFFIXES = ['Inc', 'LLC', 'Group', 'Ltd', 'and Sons'] as const;
const DEPARTMENTS = ['Books', 'Electronics', 'Garden', 'Toys', 'Clothing', 'Sports', 'Health', 'Music', 'Tools', 'Grocery'] as const;
const PRODUCT_ADJECTIVES = ['Small', 'Ergonomic', 'Rustic', 'Sleek', 'Practical', 'Handmade', 'Refined', 'Awesome', 'Generic', 'Fantastic'] as const;
const PRODUCT_MATERIALS = ['Steel', 'Wooden', 'Concrete', 'Plastic', 'Cotton', 'Granite', 'Rubber', 'Metal', 'Soft', 'Fresh'] as const;
const PRODUCTS = ['Chair', 'Car', 'Computer', 'Keyboard', 'Mouse', 'Bike', 'Ball', 'Gloves', 'Pants', 'Shirt', 'Table', 'Shoes', 'Hat', 'Towels', 'Soap'] as const;
const CURRENCIES = [['USD', 'US Dollar', '$'], ['EUR', 'Euro', 'EUR'], ['ILS', 'New Israeli Sheqel', 'ILS'], ['GBP', 'Pound Sterling', 'GBP'], ['JPY', 'Yen', 'JPY'], ['CAD', 'Canadian Dollar', '$'], ['AUD', 'Australian Dollar', '$'], ['CHF', 'Swiss Franc', 'CHF']] as const;
const TRANSACTION_TYPES = ['deposit', 'withdrawal', 'payment', 'invoice'] as const;
const FILE_EXTENSIONS = ['txt', 'pdf', 'png', 'jpg', 'json', 'csv', 'xml', 'html', 'zip', 'mp3', 'mp4', 'docx'] as const;
const FILE_TYPES = ['audio', 'image', 'text', 'video', 'application', 'font'] as const;
const MIME_TYPES = ['application/json', 'application/xml', 'application/pdf', 'text/plain', 'text/html', 'text/csv', 'image/png', 'image/jpeg', 'audio/mpeg', 'video/mp4'] as const;
const LOCALES = ['en', 'he', 'de', 'fr', 'es', 'it', 'ja', 'pt', 'nl', 'ru'] as const;
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0'
] as const;
const ADJECTIVES = ['quick', 'bright', 'silent', 'virtual', 'digital', 'primary', 'open', 'neural', 'online', 'mobile', 'solid', 'wireless'] as const;
const NOUNS = ['driver', 'protocol', 'bandwidth', 'panel', 'microchip', 'program', 'port', 'card', 'array', 'interface', 'system', 'sensor', 'firewall', 'pixel', 'alarm', 'feed', 'monitor', 'application', 'matrix', 'bus'] as const;
const VERBS = ['navigate', 'bypass', 'compress', 'index', 'copy', 'parse', 'connect', 'reboot', 'transmit', 'program', 'synthesize', 'quantify', 'override', 'generate', 'calculate', 'back up', 'hack', 'input'] as const;
const ING_VERBS = ['navigating', 'bypassing', 'compressing', 'indexing', 'copying', 'parsing', 'connecting', 'transmitting', 'programming', 'synthesizing', 'quantifying', 'overriding', 'generating', 'calculating'] as const;
const ABBREVIATIONS = ['SQL', 'PNG', 'HTTP', 'JSON', 'TCP', 'SSD', 'RAM', 'XML', 'CSS', 'API', 'USB', 'SMTP', 'FTP', 'GB', 'AI', 'SSL'] as const;
const BS_VERBS = ['implement', 'utilize', 'integrate', 'streamline', 'optimize', 'evolve', 'transform', 'embrace', 'enable', 'orchestrate'] as const;
const BS_ADJECTIVES = ['clicks-and-mortar', 'value-added', 'vertical', 'proactive', 'robust', 'revolutionary', 'scalable', 'leading-edge', 'innovative', 'intuitive'] as const;
const BS_NOUNS = ['synergies', 'paradigms', 'markets', 'partnerships', 'infrastructures', 'platforms', 'initiatives', 'channels', 'communities', 'solutions'] as const;
const CATCH_ADJECTIVES = ['Adaptive', 'Automated', 'Balanced', 'Centralized', 'Configurable', 'Distributed', 'Enhanced', 'Focused', 'Managed', 'Robust'] as const;
const CATCH_DESCRIPTORS = ['24 hour', 'actuating', 'asynchronous', 'client-driven', 'dedicated', 'fault-tolerant', 'high-level', 'modular', 'scalable', 'zero defect'] as const;
const CATCH_NOUNS = ['ability', 'adapter', 'algorithm', 'architecture', 'benchmark', 'capability', 'framework', 'middleware', 'toolset', 'workforce'] as const;
const LOREM = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit', 'sed', 'do', 'eiusmod', 'tempor', 'incididunt', 'ut', 'labore', 'et', 'dolore', 'magna', 'aliqua', 'enim', 'ad', 'minim', 'veniam', 'quis', 'nostrud', 'exercitation', 'ullamco', 'laboris', 'nisi', 'aliquip', 'ex', 'ea', 'commodo', 'consequat'] as const;

const firstName = () => pick(FIRST_NAMES);
const lastName = () => pick(LAST_NAMES);
const userName = () => `${firstName()}.${lastName()}${int(1, 99)}`.toLowerCase().replace(/[^a-z0-9.]/g, '');
const domainName = () => `${pick(DOMAIN_WORDS)}.${pick(DOMAIN_SUFFIXES)}`;
const ipv4 = () => `${int(1, 254)}.${int(0, 255)}.${int(0, 255)}.${int(1, 254)}`;
const password = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 15 }, () => alphabet[int(0, alphabet.length - 1)]).join('');
};
const fileName = () => `${slug(words(2))}.${pick(FILE_EXTENSIONS)}`;
const phone = () => `${digits(3)}-${digits(3)}-${digits(4)}`;

/** The dynamic variables, by name (without the leading `$`). Same names as Postman. */
const DYNAMIC_VARIABLES: Record<string, () => string | number | boolean> = {
  // common
  guid: () => randomUUID(),
  randomUUID: () => randomUUID(),
  timestamp: () => Math.floor(Date.now() / 1000),
  isoTimestamp: () => new Date().toISOString(),
  // text, numbers and colours
  randomAlphaNumeric: () => pick('abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
  randomBoolean: () => Math.random() < 0.5,
  randomInt: () => int(0, 1000),
  randomColor: () => pick(COLORS),
  randomHexColor: () => `#${hex(6)}`,
  randomAbbreviation: () => pick(ABBREVIATIONS),
  // internet
  randomIP: ipv4,
  randomIPV6: () => Array.from({ length: 8 }, () => hex(4)).join(':'),
  randomMACAddress: () => Array.from({ length: 6 }, () => hex(2)).join(':'),
  randomPassword: password,
  randomLocale: () => pick(LOCALES),
  randomUserAgent: () => pick(USER_AGENTS),
  randomProtocol: () => pick(PROTOCOLS),
  randomSemver: () => `${int(0, 9)}.${int(0, 9)}.${int(0, 9)}`,
  // names
  randomFirstName: firstName,
  randomLastName: lastName,
  randomFullName: () => `${firstName()} ${lastName()}`,
  randomNamePrefix: () => pick(NAME_PREFIXES),
  randomNameSuffix: () => pick(NAME_SUFFIXES),
  // profession
  randomJobArea: () => pick(JOB_AREAS),
  randomJobDescriptor: () => pick(JOB_DESCRIPTORS),
  randomJobTitle: () => `${pick(JOB_DESCRIPTORS)} ${pick(JOB_AREAS)} ${pick(JOB_TYPES)}`,
  randomJobType: () => pick(JOB_TYPES),
  // phone, address and location
  randomPhoneNumber: phone,
  randomPhoneNumberExt: () => `${int(10, 99)}-${phone()}`,
  randomCity: () => pick(CITIES),
  randomStreetName: () => `${pick(STREETS)} ${pick(STREET_SUFFIXES)}`,
  randomStreetAddress: () => `${int(1, 9999)} ${pick(STREETS)} ${pick(STREET_SUFFIXES)}`,
  randomSecondaryAddress: () => `${pick(['Apt.', 'Suite'])} ${int(100, 999)}`,
  randomCountry: () => pick(COUNTRIES)[0],
  randomCountryCode: () => pick(COUNTRIES)[1],
  randomLatitude: () => (Math.random() * 180 - 90).toFixed(4),
  randomLongitude: () => (Math.random() * 360 - 180).toFixed(4),
  // images
  randomAvatarImage: () => `https://i.pravatar.cc/150?u=${hex(8)}`,
  randomImageUrl: () => `https://picsum.photos/seed/${hex(6)}/640/480`,
  randomImageDataUri: () => `data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22${int(10, 200)}%22%20height%3D%22${int(10, 200)}%22%2F%3E`,
  // finance
  randomBankAccount: () => digits(8),
  randomBankAccountName: () => `${pick(['Checking', 'Savings', 'Money Market', 'Investment', 'Credit Card'])} Account`,
  randomCreditCardMask: () => digits(4),
  randomBankAccountBic: () => Array.from({ length: 8 }, () => pick('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''))).join(''),
  randomBankAccountIban: () => `${pick(COUNTRIES)[1]}${digits(20)}`,
  randomTransactionType: () => pick(TRANSACTION_TYPES),
  randomCurrencyCode: () => pick(CURRENCIES)[0],
  randomCurrencyName: () => pick(CURRENCIES)[1],
  randomCurrencySymbol: () => pick(CURRENCIES)[2],
  randomBitcoin: () => `1${Array.from({ length: 33 }, () => pick('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.split(''))).join('')}`,
  // business
  randomCompanyName: () => `${lastName()} ${pick(COMPANY_SUFFIXES)}`,
  randomCompanySuffix: () => pick(COMPANY_SUFFIXES),
  randomBs: () => `${pick(BS_VERBS)} ${pick(BS_ADJECTIVES)} ${pick(BS_NOUNS)}`,
  randomBsAdjective: () => pick(BS_ADJECTIVES),
  randomBsBuzz: () => pick(BS_VERBS),
  randomBsNoun: () => pick(BS_NOUNS),
  // catchphrases
  randomCatchPhrase: () => `${pick(CATCH_ADJECTIVES)} ${pick(CATCH_DESCRIPTORS)} ${pick(CATCH_NOUNS)}`,
  randomCatchPhraseAdjective: () => pick(CATCH_ADJECTIVES),
  randomCatchPhraseDescriptor: () => pick(CATCH_DESCRIPTORS),
  randomCatchPhraseNoun: () => pick(CATCH_NOUNS),
  // databases
  randomDatabaseColumn: () => pick(['id', 'name', 'email', 'createdAt', 'updatedAt', 'status', 'title', 'token']),
  randomDatabaseType: () => pick(['int', 'varchar', 'text', 'boolean', 'timestamp', 'bigint', 'float']),
  randomDatabaseCollation: () => pick(['utf8_general_ci', 'utf8_unicode_ci', 'utf8mb4_bin', 'ascii_general_ci']),
  randomDatabaseEngine: () => pick(['InnoDB', 'MyISAM', 'MEMORY', 'ARCHIVE']),
  // dates
  randomDateFuture: () => dateOffset(1, 365).toString(),
  randomDatePast: () => dateOffset(-365, -1).toString(),
  randomDateRecent: () => dateOffset(-1, 0).toString(),
  randomWeekday: () => pick(WEEKDAYS),
  randomMonth: () => pick(MONTHS),
  // domains, emails and user names
  randomDomainName: domainName,
  randomDomainSuffix: () => pick(DOMAIN_SUFFIXES),
  randomDomainWord: () => pick(DOMAIN_WORDS),
  randomEmail: () => `${userName()}@${domainName()}`,
  randomExampleEmail: () => `${userName()}@${pick(EXAMPLE_DOMAINS)}`,
  randomUserName: userName,
  randomUrl: () => `${pick(PROTOCOLS)}://${domainName()}`,
  // files and directories
  randomFileName: fileName,
  randomFileType: () => pick(FILE_TYPES),
  randomFileExt: () => pick(FILE_EXTENSIONS),
  randomCommonFileName: fileName,
  randomCommonFileType: () => pick(FILE_TYPES),
  randomCommonFileExt: () => pick(FILE_EXTENSIONS),
  randomFilePath: () => `/${slug(words(1))}/${slug(words(1))}/${fileName()}`,
  randomDirectoryPath: () => `/${slug(words(1))}/${slug(words(1))}`,
  randomMimeType: () => pick(MIME_TYPES),
  // stores
  randomPrice: () => (Math.random() * 1000).toFixed(2),
  randomProduct: () => pick(PRODUCTS),
  randomProductAdjective: () => pick(PRODUCT_ADJECTIVES),
  randomProductMaterial: () => pick(PRODUCT_MATERIALS),
  randomProductName: () => `${pick(PRODUCT_ADJECTIVES)} ${pick(PRODUCT_MATERIALS)} ${pick(PRODUCTS)}`,
  randomDepartment: () => pick(DEPARTMENTS),
  // grammar
  randomNoun: () => pick(NOUNS),
  randomVerb: () => pick(VERBS),
  randomIngverb: () => pick(ING_VERBS),
  randomAdjective: () => pick(ADJECTIVES),
  randomWord: () => pick([...NOUNS, ...ADJECTIVES, ...VERBS]),
  randomWords: () => Array.from({ length: int(2, 5) }, () => pick([...NOUNS, ...ADJECTIVES, ...VERBS])).join(' '),
  randomPhrase: () => `${capitalize(pick(VERBS))} the ${pick(ADJECTIVES)} ${pick(ABBREVIATIONS)} ${pick(NOUNS)}!`,
  // lorem ipsum
  randomLoremWord: () => pick(LOREM),
  randomLoremWords: () => words(3),
  randomLoremSentence: sentence,
  randomLoremSentences: () => Array.from({ length: int(2, 6) }, sentence).join(' '),
  randomLoremParagraph: paragraph,
  randomLoremParagraphs: () => Array.from({ length: 3 }, paragraph).join('\n'),
  randomLoremText: paragraph,
  randomLoremSlug: () => slug(words(3)),
  randomLoremLines: () => Array.from({ length: int(1, 5) }, sentence).join('\n')
};

/** Value of a dynamic variable such as `$guid` (with the `$`), or undefined when unknown. */
export function resolveDynamicVariable(name: string): string | undefined {
  const key = name.startsWith('$') ? name.slice(1) : '';
  if (!key || !Object.prototype.hasOwnProperty.call(DYNAMIC_VARIABLES, key)) {
    return undefined;
  }
  return String(DYNAMIC_VARIABLES[key]());
}

/** All dynamic variable names, each with its leading `$`. */
export function listDynamicVariableNames(): string[] {
  return Object.keys(DYNAMIC_VARIABLES).map(name => `$${name}`);
}
