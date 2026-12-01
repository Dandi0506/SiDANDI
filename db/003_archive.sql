-- SiDANDI Fase 3: Sistem Pengarsipan Dokumen & Permintaan Akses Dokumen.
-- Berkas .docx disimpan di Cloudflare R2 pada path: Archive/<Nama Author>/<dokumen.docx>

create table if not exists archive_documents (
  id              text primary key,
  title           text not null,
  doc_type        text not null default 'Umum',
  file_name       text not null,
  r2_key          text not null,
  author_username text not null,
  author_name     text not null,
  author_role     text not null,
  file_size       integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists archive_documents_created_idx on archive_documents (created_at desc);
create index if not exists archive_documents_author_idx  on archive_documents (author_username);

create table if not exists archive_requests (
  id                 text primary key,
  document_id        text not null references archive_documents (id) on delete cascade,
  requester_username text not null,
  requester_name     text not null,
  requester_role     text not null,
  note               text not null default '',
  status             text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at         timestamptz not null default now(),
  resolved_at        timestamptz
);
create index if not exists archive_requests_doc_idx on archive_requests (document_id, created_at desc);
create index if not exists archive_requests_req_idx on archive_requests (requester_username);

alter table archive_documents enable row level security;
alter table archive_requests  enable row level security;
