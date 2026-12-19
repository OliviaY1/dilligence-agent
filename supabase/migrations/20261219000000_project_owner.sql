-- The Clerk user id of the consultant who created the project. Projects made
-- before sign-in existed have none and belong to nobody until one is set by hand:
--   update projects set owner = '<clerk user id>' where owner is null;
alter table projects add column if not exists owner text;
create index if not exists projects_owner on projects (owner);
