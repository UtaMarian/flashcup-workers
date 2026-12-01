-- Player card shows the player's level, not an OVR rating — fix that line
-- in the 3.0.0 changelog entry. Touches only the 3.0.0 row, and only if the
-- original wording is still there (an admin edit is left alone).
UPDATE "ChangelogEntry"
SET "translations" = replace(replace("translations",
      'Cardul arată nivelul general (OVR), o ramă după nivel',
      'Cardul arată nivelul tău, o ramă după nivel'),
      'The card shows your overall rating (OVR), a frame based on your level',
      'The card shows your level, a frame based on it'),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "version" = '3.0.0' AND "translations" LIKE '%(OVR)%';
