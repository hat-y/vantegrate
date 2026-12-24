-- T13 (sellium-records S23b): whether a person saved the view. The views of before were written by
-- the screen on every change of the address, so none of them is somebody's choice: they all start
-- false and only their columns count. Nothing is changed nor deleted; a save by the person sets
-- it. Grants and row level security are the table's (0014): INSERT is table-wide and UPDATE is
-- granted per column.
ALTER TABLE view_preferences ADD COLUMN is_saved_by_person BOOLEAN NOT NULL DEFAULT false;
GRANT UPDATE (is_saved_by_person) ON view_preferences TO vantegrate_app;
