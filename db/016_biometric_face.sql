-- 016_biometric_face.sql — Additive table for employee biometric face templates (128-d embeddings, RLS enabled)

create table if not exists employee_face_templates (
  employee_id   integer primary key references employees (id) on delete cascade,
  descriptor    jsonb not null,
  model_version varchar(64) not null default 'face-api-128d-v1',
  enrolled_by   text not null,
  enrolled_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    text
);

create index if not exists employee_face_templates_active_idx
  on employee_face_templates (employee_id)
  where revoked_at is null;

alter table employee_face_templates enable row level security;
