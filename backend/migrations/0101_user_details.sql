-- Job title and phone of a person (odd/tasks/setup-vantegrate-look.md, S13, T14b). Both optional:
-- NULL is «not told». Additive: the previous API version neither reads nor writes them. The table
-- already has RLS and the grants of the app role.

ALTER TABLE users
    ADD COLUMN job_title TEXT CHECK (char_length(job_title) BETWEEN 1 AND 80),
    ADD COLUMN phone TEXT CHECK (char_length(phone) BETWEEN 1 AND 40);
