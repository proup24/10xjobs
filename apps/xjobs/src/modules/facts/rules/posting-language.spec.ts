import { htmlToPlainText } from '../../ingest/normalize/text';
import {
  detectPostingLanguages,
  isShortNonProse,
  sentencePieces,
} from './posting-language';
import {
  BILINGUAL_BULLETS,
  CLEAN,
  EWEBWORLD,
  FRENCH_BULLETS,
  LESVEXA_HTML,
  LESVEXA_STORED,
  RENDERED_EN,
  RENDERED_FR,
  VIETNAMESE_POST,
} from './posting-language.fixtures.testing';

const ENGLISH = [
  'We are looking for a senior backend engineer to join our payments team. You will design and build the services that move money between our customers and their banks.',
  'You have at least five years of experience with Go or Python, you care about reliability, and you enjoy working closely with product managers and designers.',
  'We offer a competitive salary, flexible hours, a yearly learning budget and the option to work from home most of the week.',
].join('\n\n');

const SPANISH = [
  'Buscamos un ingeniero de backend con experiencia para unirse a nuestro equipo de pagos. Diseñarás y construirás los servicios que conectan a nuestros clientes con sus bancos.',
  'Tienes al menos cinco años de experiencia con Go o Python, te importa la fiabilidad y disfrutas trabajando de cerca con el equipo de producto.',
  'Ofrecemos un salario competitivo, horario flexible, un presupuesto anual para formación y la posibilidad de trabajar desde casa.',
].join('\n\n');

const FRENCH = [
  'Nous recherchons un ingénieur backend expérimenté pour rejoindre notre équipe paiements. Vous concevrez et développerez les services qui relient nos clients à leurs banques.',
  "Vous avez au moins cinq ans d'expérience avec Go ou Python, la fiabilité vous tient à cœur et vous aimez travailler avec les équipes produit et design.",
  'Nous offrons un salaire compétitif, des horaires flexibles, un budget formation annuel et la possibilité de télétravailler la plupart de la semaine.',
].join('\n\n');

const ENGLISH_FR = [
  'We are a fast-growing fintech based in Paris, building the payment infrastructure for small businesses across Europe.',
  'You will own the services that move money between our customers and their banks, and you will work closely with our product team.',
].join('\n\n');

const PORTUGUESE = [
  'Estamos à procura de um engenheiro de backend com experiência para integrar a nossa equipa de pagamentos em Lisboa. Vais desenhar e construir os serviços que ligam os nossos clientes aos seus bancos.',
  'Tens pelo menos cinco anos de experiência com Go ou Python, preocupas-te com a fiabilidade e gostas de trabalhar de perto com a equipa de produto.',
  'Oferecemos um salário competitivo, horário flexível, um orçamento anual para formação e a possibilidade de trabalhar a partir de casa.',
].join('\n\n');

/** Scored close to Galician by franc. */
const PORTUGUESE_SHORT = [
  'Procuramos um engenheiro de backend para integrar a nossa equipa de pagamentos. Vais desenhar e construir os serviços que ligam os nossos clientes aos seus bancos.',
  'Tens pelo menos cinco anos de experiência com Go ou Python e gostas de trabalhar com a equipa de produto.',
  'Oferecemos um salário competitivo, horário flexível e a possibilidade de trabalhar a partir de casa.',
].join('\n\n');

/** French and English sentences alternating in one paragraph. */
const ALTERNATING =
  'Nous recherchons un développeur backend senior. We are looking for a senior backend developer. Vous travaillerez sur notre plateforme de paiement en Java. You will work on our payment platform in Java. Nous offrons un salaire attractif et du télétravail. We offer an attractive salary and remote work options.';

// franc scores this Danish sentence nob 1.000, dan 0.932: surely Bokmål by 0.068.
const KUBERNETES_DA =
  'Erfaring med Kubernetes, Terraform og cloudplatforme som AWS eller Azure er en fordel, men ikke et krav.';

describe('detectPostingLanguages', () => {
  it('detects an English posting', () => {
    expect(detectPostingLanguages(ENGLISH)).toEqual({
      codes: ['en'],
      closeCalls: [],
      confident: true,
    });
  });

  it('detects a Spanish posting', () => {
    expect(detectPostingLanguages(SPANISH)).toEqual({
      codes: ['es'],
      closeCalls: [],
      confident: true,
    });
  });

  it('a French posting with one English line is French only', () => {
    const text = `${FRENCH}\n\nPlease apply with your resume in English or French.`;
    expect(detectPostingLanguages(text)).toEqual({
      codes: ['fr'],
      closeCalls: [],
      confident: true,
    });
  });

  it('a bilingual French and English posting gives both', () => {
    const text = `${FRENCH}\n\n${ENGLISH_FR}`;
    const result = detectPostingLanguages(text);
    expect(result.confident).toBe(true);
    expect([...result.codes].sort()).toEqual(['en', 'fr']);
  });

  it('a paragraph alternating French and English never gives another language', () => {
    expect(ALTERNATING.length).toBeGreaterThan(200);
    const r = detectPostingLanguages(ALTERNATING);
    expect(r.codes.every((c) => c === 'fr' || c === 'en')).toBe(true);
    expect(r.closeCalls).toEqual([]);
  });

  it('a Portuguese posting is Portuguese, never Galician', () => {
    expect(detectPostingLanguages(PORTUGUESE)).toEqual({
      codes: ['pt'],
      closeCalls: [],
      confident: true,
    });
    expect(detectPostingLanguages(PORTUGUESE_SHORT).codes).not.toContain('gl');
  });

  it('a short text is not confident', () => {
    expect(
      detectPostingLanguages('Senior backend engineer, Go, remote in Europe.'),
    ).toEqual({ codes: [], closeCalls: [], confident: false });
    expect(detectPostingLanguages('')).toEqual({
      codes: [],
      closeCalls: [],
      confident: false,
    });
  });

  it('a text with no detectable paragraph is not confident', () => {
    const text = Array.from(
      { length: 20 },
      (_, i) => `- Go ${i}, Kafka, gRPC`,
    ).join('\n');
    expect(text.length).toBeGreaterThan(200);
    expect(detectPostingLanguages(text)).toEqual({
      codes: [],
      closeCalls: [],
      confident: false,
    });
  });

  it('Lesvexa as stored is Spanish', () => {
    expect(detectPostingLanguages(LESVEXA_STORED)).toEqual({
      codes: ['es'],
      closeCalls: [],
      confident: true,
    });
  });

  it('Lesvexa with its breaks restored is Spanish', () => {
    expect(detectPostingLanguages(htmlToPlainText(LESVEXA_HTML))).toEqual({
      codes: ['es'],
      closeCalls: [],
      confident: true,
    });
  });

  it.each([
    ['es', 'es'],
    ['pt_pt', 'pt'],
    ['pt_br', 'pt'],
    ['it', 'it'],
    ['ro', 'ro'],
    ['fr', 'fr'],
    ['pl', 'pl'],
    ['sv', 'sv'],
    ['de', 'de'],
    ['en', 'en'],
  ] as const)(
    'a clean %s posting in a clearly separated language is sure',
    (key, code) => {
      expect(detectPostingLanguages(CLEAN[key])).toEqual({
        codes: [code],
        closeCalls: [],
        confident: true,
      });
    },
  );

  it.each(Object.keys(CLEAN) as (keyof typeof CLEAN)[])(
    'a clean %s posting is never surely another language',
    (key) => {
      const L = key.slice(0, 2);
      const r = detectPostingLanguages(CLEAN[key]);
      expect(r.confident).toBe(true);
      expect(r.codes.every((c) => c === L)).toBe(true);
      expect(r.closeCalls.every((s) => s.includes(L))).toBe(true);
      expect(r.codes.length + r.closeCalls.length).toBeGreaterThan(0);
    },
  );

  it('Malay and Croatian are always a close call of their whole group', () => {
    expect(detectPostingLanguages(CLEAN.ms)).toEqual({
      codes: [],
      closeCalls: [['id', 'ms']],
      confident: true,
    });
    expect(detectPostingLanguages(CLEAN.id)).toEqual({
      codes: [],
      closeCalls: [['id', 'ms']],
      confident: true,
    });
    expect(detectPostingLanguages(CLEAN.hr)).toEqual({
      codes: [],
      closeCalls: [['bs', 'hr', 'sr']],
      confident: true,
    });
  });

  it.each([
    // A {da, nb} close call, under the share filter on its own.
    [
      'a close call',
      'Vi søger en erfaren udvikler til vores team i København.',
    ],
    // A sure Danish piece, under the share filter on its own.
    [
      'a sure piece',
      'Vi tilbyder fleksible arbejdstider og mulighed for hjemmearbejde.',
    ],
  ])(
    'a Danish posting surely read as Bokmål keeps Danish as a close call (%s)',
    (_, danish) => {
      const text = [KUBERNETES_DA, KUBERNETES_DA, danish].join('\n\n');
      expect(text.length).toBeGreaterThanOrEqual(200);
      const r = detectPostingLanguages(text);
      expect(r.confident).toBe(true);
      expect(
        r.codes.every((c) => c === 'da') ||
          r.closeCalls.some((s) => s.includes('da')),
      ).toBe(true);
      if (r.codes.includes('nb'))
        expect(r.closeCalls.some((s) => s.includes('da'))).toBe(true);
    },
  );

  it('a sure code with no other group member seen gains no close call', () => {
    expect(
      detectPostingLanguages([KUBERNETES_DA, KUBERNETES_DA].join('\n\n')),
    ).toEqual({ codes: ['nb'], closeCalls: [], confident: true });
  });

  it('splits flattened sentences but not Next.js', () => {
    const sentences = [
      'Buscamos un desarrollador con experiencia en Next.js y 2.5 años trabajando en productos reales.',
      'Trabajarás de cerca con el equipo de producto para decidir qué construimos cada semana.',
      'Ofrecemos un salario competitivo, horario flexible y formación continua para todo el equipo.',
      'También ofrecemos la posibilidad de trabajar desde casa varios días a la semana.',
    ];
    const text = sentences.join('');
    expect(sentencePieces(text)).toEqual(sentences);
    expect(detectPostingLanguages(text)).toEqual({
      codes: ['es'],
      closeCalls: [],
      confident: true,
    });
  });

  it('a runner-up with the same ISO code is the same language', () => {
    const text =
      'ما به دنبال یک مهندس نرم افزار با تجربه برای پیوستن به تیم پشتیبان خود هستیم. شما مسئول طراحی و نگهداری سرویس هایی خواهید بود که هر روز هزاران مشتری از آن ها استفاده می کنند. ما حقوق مناسب و ساعت کاری انعطاف پذیر ارائه می دهیم و امکان کار از خانه را فراهم می کنیم.';
    expect(detectPostingLanguages(text).codes).toEqual(['fa']);
  });
});

/** Four Spanish sentences of 50+ characters, each a bullet. */
const SPANISH_LONG_BULLETS = [
  '• Diseñarás y construirás los servicios que conectan a nuestros clientes con sus bancos.',
  '• Trabajarás de cerca con el equipo de producto para decidir qué construimos y por qué.',
  '• Escribirás pruebas automatizadas y cuidarás la calidad del código en cada revisión.',
  '• Participarás en las guardias del equipo y en la mejora continua de la plataforma.',
].join('\n');

describe('short non-prose lines', () => {
  it.each([
    '• HTML, CSS & JavaScript',
    '- Go',
    '* React',
    '▪ Kafka',
    '✓ Remote',
    '→ Paris',
    '🚀 Join us',
    '1. Full-Stack Engineer (.NET)',
    '2) Backend',
    'Experience: 5+ Years',
    'Required Skills:',
    'Lieu : Paris',
    'Contrat : CDI',
    'https://example.com/jobs',
    '#hiring #remote #dotnet',
  ])('leaves out the short line %j', (line) => {
    expect(isShortNonProse(line)).toBe(true);
  });

  it.each([
    'Hello LinkedIn!',
    'eWebWorld is Hiring!',
    '5 years of experience with Go',
    'Interested candidates can share: x', // four words before the colon
    'hiring fullstackdeveloper dotnetdeveloper', // joined tags, no #
    '#hiring and more', // not every word is a tag
    '• Concevoir et développer des API REST pour nos clients', // 50+ chars
    'Note: we hire across Europe and support relocation for the right person', // 50+ chars
  ])('keeps the line %j', (line) => {
    expect(isShortNonProse(line)).toBe(false);
  });

  it('eWebWorld (English labels and tool lists) is not confident', () => {
    expect(detectPostingLanguages(EWEBWORLD)).toEqual({
      codes: [],
      closeCalls: [],
      confident: false,
    });
  });

  it('a French post with short bullets and labels keeps French', () => {
    expect(detectPostingLanguages(FRENCH_BULLETS)).toEqual({
      codes: ['fr'],
      closeCalls: [],
      confident: true,
    });
  });

  it('a bilingual post with short bullets gives both', () => {
    const r = detectPostingLanguages(BILINGUAL_BULLETS);
    expect(r.confident).toBe(true);
    expect([...r.codes].sort()).toEqual(['en', 'fr']);
  });

  it('long bullet sentences still vote', () => {
    expect(SPANISH_LONG_BULLETS.length).toBeGreaterThan(200);
    expect(detectPostingLanguages(SPANISH_LONG_BULLETS)).toEqual({
      codes: ['es'],
      closeCalls: [],
      confident: true,
    });
  });

  it.each([
    ['en', RENDERED_EN],
    ['fr', RENDERED_FR],
  ] as const)(
    'a rendered %s email body still reads as its language (send-time check)',
    (code, body) => {
      expect(detectPostingLanguages(body)).toEqual({
        codes: [code],
        closeCalls: [],
        confident: true,
      });
    },
  );
});

/** Exactly 100 characters each, one sure piece. */
const EN_100 =
  'We are hiring a senior backend engineer who will build and run payment services with our small team.';
const FR_100 =
  'Nous recherchons un développeur backend senior pour rejoindre notre équipe de paiement à Casablanca.';
const NOT_CONFIDENT = { codes: [], closeCalls: [], confident: false };
const only = (code: string) => ({
  codes: [code],
  closeCalls: [],
  confident: true,
});

describe('short texts', () => {
  it('the Vietnamese post is Vietnamese', () => {
    expect(detectPostingLanguages(VIETNAMESE_POST)).toEqual(only('vi'));
  });

  it('100 sure characters are enough', () => {
    expect(EN_100).toHaveLength(100);
    expect(FR_100).toHaveLength(100);
    expect(detectPostingLanguages(EN_100)).toEqual(only('en'));
    expect(detectPostingLanguages(FR_100)).toEqual(only('fr'));
  });

  it('99 are not', () => {
    expect(detectPostingLanguages(EN_100.slice(0, -1))).toEqual(NOT_CONFIDENT);
  });

  it('99 sure characters in a longer text are not', () => {
    expect(
      detectPostingLanguages(EN_100.slice(0, -1) + '\nGo, Kafka, gRPC'),
    ).toEqual(NOT_CONFIDENT);
  });

  it('two languages under 200 are not confident', () => {
    expect(detectPostingLanguages(EN_100.slice(0, -1) + '\n' + FR_100)).toEqual(
      NOT_CONFIDENT,
    );
  });

  it('two languages at 200 are both kept', () => {
    expect(detectPostingLanguages(EN_100 + '\n' + FR_100)).toEqual({
      codes: ['en', 'fr'],
      closeCalls: [],
      confident: true,
    });
  });

  it('a short text with a close call is not confident', () => {
    expect(
      detectPostingLanguages(
        KUBERNETES_DA +
          '\nVi søger en erfaren udvikler til vores team i København.',
      ),
    ).toEqual(NOT_CONFIDENT);
  });

  // franc reads these as French by 0.06 to 0.08.
  it.each([
    'Urgent requirement: Senior Java Developer, Hyderabad / Bangalore / Pune / Chennai, 5-8 yrs exp, immediate joiners preferred, 25 LPA max',
    'Immediate requirement: Senior React Developer, 5+ yrs experience, remote, contract position, interested candidates please comment or DM',
  ])('a short text with a narrow lead is not confident (%#)', (post) => {
    expect(detectPostingLanguages(post)).toEqual(NOT_CONFIDENT);
  });

  // The first is Danish read as Bokmål by 0.068; the others lead by more than 0.10.
  it.each([
    KUBERNETES_DA,
    'Vi søger en dygtig udvikler, der har lyst til at arbejde med vores kunder og være med til at bygge nye løsninger hver dag.',
    'Me ser etter ein dyktig utviklar som har lyst til å arbeide tett med kundane våre og vere med på å byggje nye løysingar.',
  ])('a short text is never surely Danish or Norwegian (%#)', (post) => {
    expect(detectPostingLanguages(post)).toEqual(NOT_CONFIDENT);
  });

  it.each([
    'HIRING Senior Software Engineer I - RELX Vue.js + Node.js + Firebase Raleigh, US / Remote https://lnkd.in/gFGFJ9-8 vuejs vuejobs fullstack frontend',
    'Hiring: OHana Entreprise - Full-Stack Developer, Node.js / React / Flutter Location: Remote - Worldwide https://lnkd.in/eNa8vZgm javascript reactjs nodejs vuejs jobs hiring',
    'Fusemachines is hiring a remote Senior AI Agent Engineer Fusemachines remotework remotejob workfromhome Python LangGraph LangChain GoogleADK DistributedSystems PostgreSQL',
  ])('short English posts never give another language (%#)', (post) => {
    const r = detectPostingLanguages(post);
    expect(r.codes.every((c) => c === 'en')).toBe(true);
    expect(r.closeCalls).toEqual([]);
  });
});
