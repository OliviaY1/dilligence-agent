-- Each rationale sentence with the verbatim quotes it rests on: [{ "text", "sources": [quote] }].
-- Null on claims assessed before sentences were sourced.
alter table claims add column if not exists rationale_sources jsonb;
