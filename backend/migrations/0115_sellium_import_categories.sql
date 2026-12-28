-- Categories alone from a file (sellium-any-excel S4): a third object of a load. Widens the
-- check of 0104; the previous API keeps writing the two it knew.
ALTER TABLE sellium_imports DROP CONSTRAINT sellium_imports_object_check;
ALTER TABLE sellium_imports ADD CONSTRAINT sellium_imports_object_check
    CHECK (object IN ('Product', 'Customer', 'Category'));
