-- T9c2: muting permission sets. The app role gets only the DML the routes use (S19, minimum
-- grants), column-level UPDATE where just some columns change.
-- Create (with the group's one muting set, S25) and delete (grants go through ON DELETE CASCADE,
-- which runs as the table owner). The owning group and the key never change.
GRANT INSERT, DELETE ON muting_permission_sets TO vantegrate_app;
GRANT UPDATE (label, description, updated_at) ON muting_permission_sets TO vantegrate_app;
-- Mutes are replaced as a whole (delete + insert), never edited in place.
GRANT INSERT, DELETE ON muting_permission_set_grants TO vantegrate_app;
