-- What a job needs before it moves into a route stage.
ALTER TABLE "RouteStage"
  ADD COLUMN "requiredDocuments" "DocumentType"[] DEFAULT ARRAY[]::"DocumentType"[],
  ADD COLUMN "requiredFields" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- The seeded UK to Cyprus route gets the platform's defaults, on stages that still have their
-- seeded names. A stage a workspace renamed is left with no requirements.
UPDATE "RouteStage" AS stage
SET "requiredDocuments" = defaults.documents::"DocumentType"[],
    "requiredFields" = defaults.fields
FROM "Route" AS route,
  (VALUES
    ('Registration', ARRAY['V5C', 'PURCHASE_INVOICE'], ARRAY['vin', 'ukRegistration', 'make', 'model']),
    ('Greece', ARRAY['REGISTRATION'], ARRAY['registrationCountry']),
    ('Shipping', ARRAY['TRANSPORT'], ARRAY[]::TEXT[]),
    ('Cyprus', ARRAY['CUSTOMS'], ARRAY['expectedDeliveryDate'])
  ) AS defaults(name, documents, fields)
WHERE stage."routeId" = route."id"
  AND route."systemKey" = 'uk-cyprus'
  AND stage."name" = defaults.name;
