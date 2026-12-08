/**
 * Words that name a concrete skill: languages, frameworks, tools, platforms and methods, across tech, design, data,
 * marketing, finance and operations. Matching a CV against these, rather than against every word in a job post, is what
 * tells a React developer's fit with a React job apart from a Linux kernel job: long posts share dozens of everyday words
 * ("systems", "platform", "teams") with any CV.
 *
 * Entries are single tokens as `tokenize()` produces them (lower case, synonyms applied, so "nodejs" is "node.js").
 */
export const SKILLS = new Set(
  `
  javascript typescript python java kotlin  objective-c  golang rust ruby php perl scala elixir erlang haskell clojure
  c c++ c# .net dotnet f# dart lua r matlab julia bash  powershell sql nosql graphql solidity cobol fortran vba
  html css sass scss  tailwind tailwindcss bootstrap jquery
  react next.js vue vue.js nuxt angular svelte sveltekit remix gatsby redux mobx rxjs webpack vite babel storybook
  node.js  nestjs fastify koa deno  django flask fastapi rails laravel symfony  springboot spring-boot asp.net
  blazor phoenix gin 
  react-native flutter ionic xamarin android ios swiftui jetpack
  postgresql postgres mysql mariadb sqlite oracle mssql mongodb redis elasticsearch opensearch cassandra dynamodb
  firestore firebase supabase neo4j clickhouse snowflake bigquery redshift databricks kafka rabbitmq nats sqs pubsub
  prisma typeorm sequelize drizzle hibernate
  aws azure gcp cloudflare vercel netlify heroku digitalocean lambda ec2 s3 cloudfront
  docker kubernetes k8s helm terraform ansible pulumi jenkins gitlab github circleci argocd nginx apache istio
  prometheus grafana datadog sentry elk linux unix ubuntu debian centos windows macos
  git ci/cd devops sre microservices serverless  grpc websocket websockets socket.io oauth jwt
  pandas numpy scipy scikit-learn sklearn tensorflow pytorch keras jax  hadoop pyspark airflow dbt mlflow
  llm llms nlp langchain openai huggingface transformers rag
  tableau powerbi looker metabase  spreadsheets
  selenium cypress playwright jest vitest mocha pytest junit
  figma sketch xd photoshop illustrator indesign aftereffects premiere blender canva ux ui wireframing prototyping
  seo sem ppc hubspot salesforce mailchimp marketo hootsuite copywriting
  quickbooks xero tally sap erp ifrs gaap bookkeeping payroll audit auditing taxation
  jira confluence agile scrum kanban
  embedded fpga verilog vhdl rtos arduino raspberry
   tcp/ip dns bgp cisco firewall  pentesting siem soc
  blockchain web3 ethereum
  `
    .split(/\s+/)
    .filter(Boolean),
);

/** Tokens that look like a technology even if they're not listed: "next.js", "c++", "c#", "ci/cd". */
const TECHY = /^[a-z][a-z0-9]*(\.js|\.net|\+\+|#)$/;

export const isSkill = (token: string) => SKILLS.has(token) || TECHY.test(token);

/** Spoken languages a job can require fluency in. English is left out: nearly every post is written in it. */
const LANGUAGES = [
  "japanese",
  "german",
  "french",
  "spanish",
  "mandarin",
  "chinese",
  "cantonese",
  "korean",
  "portuguese",
  "italian",
  "dutch",
  "arabic",
  "russian",
  "polish",
  "turkish",
  "hebrew",
  "swedish",
  "norwegian",
  "danish",
  "finnish",
  "czech",
  "greek",
  "hindi",
  "thai",
  "vietnamese",
  "indonesian",
  "ukrainian",
  "romanian",
  "hungarian",
] as const;

/**
 * A spoken language the job requires fluency in, such as "japanese" for "JLPT N1" or "fluent German", or null.
 * Mentions like "German customers" or "a plus" don't count: only a fluency word next to the language.
 */
export function requiredLanguage(text: string): string | null {
  if (/\bJLPT\b|\bN1\b.{0,20}japanese|japanese.{0,20}\bN[12]\b/i.test(text)) return "japanese";
  const langs = LANGUAGES.join("|");
  const fluency = "fluent|fluency|native|business[- ]level|professional[- ]level|proficient|proficiency|bilingual|advanced";
  const re = new RegExp(
    `\\b(?:${fluency})\\b(?:\\s+\\w+){0,3}?\\s+\\b(${langs})\\b|\\b(${langs})\\b\\s*(?:\\(|:|-)?\\s*(?:\\w+\\s+){0,2}?\\b(?:${fluency}|speaker|c1|c2)\\b`,
    "i",
  );
  const m = re.exec(text);
  if (!m) return null;
  const lang = (m[1] ?? m[2])!.toLowerCase();
  // "Fluent in English and Japanese is a plus" is a nice-to-have, not a requirement.
  const tail = text.slice(m.index, m.index + m[0].length + 40);
  if (/\b(a plus|nice to have|bonus|preferred|advantage)\b/i.test(tail)) return null;
  return lang;
}

/** Title words for levels above an individual role, used to flag jobs more senior than the one the user asked for. */
export const ABOVE_LEVEL = /\b(staff|principal|lead|head|director|vp|chief|architect|manager)\b/i;
/** Level words left out when comparing titles: "Senior Software Engineer" is still a Software Engineer job. */
export const LEVEL_WORDS = new Set(["senior", "sr", "junior", "jr", "mid", "mid-level", "entry", "entry-level", "intern", "ii", "iii", "iv", "i"]);
