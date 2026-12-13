-- Fictional inventory for a freshly initialized, disposable test database.
BEGIN;
SET LOCAL search_path TO medishield, public;

INSERT INTO hospitals (id, code, legal_name, display_name, status) VALUES
  ('11111111-1111-4111-8111-111111111111', 'FICTION-A', 'Fiction Alpha', 'Fiction Alpha', 'ACTIVE'),
  ('22222222-2222-4222-8222-222222222222', 'FICTION-B', 'Fiction Beta', 'Fiction Beta', 'ACTIVE'),
  ('33333333-3333-4333-8333-333333333333', 'FICTION-C', 'Fiction Hidden', 'Fiction Hidden', 'ACTIVE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, email, display_name, status) VALUES
  ('00000000-0000-4000-8000-000000000701', 'fixture-inventory@example.test', 'Fictional Inventory Fixture', 'ACTIVE');

INSERT INTO departments (hospital_id, code, name)
SELECT id, 'INV', 'Fictional General Department'
FROM hospitals WHERE code IN ('FICTION-A', 'FICTION-B', 'FICTION-C');

INSERT INTO wards (id, hospital_id, department_id, code, name, floor, active)
SELECT ('00000000-0000-4000-8000-0000000008' || f.suffix)::uuid,
       d.hospital_id, d.id, f.ward_code, f.display_name, f.floor, f.active
FROM (VALUES
  ('01', 'FICTION-A', 'A-GEN', 'General ward', '1', true),
  ('02', 'FICTION-A', 'A-OBS', 'Observation ward', '2', true),
  ('03', 'FICTION-A', 'A-OLD', 'Closed ward', '3', false),
  ('04', 'FICTION-B', 'B-DAY', 'Day ward', '1', true),
  ('05', 'FICTION-C', 'C-PRV', 'Hidden ward', '1', true)
) AS f(suffix, hospital_code, ward_code, display_name, floor, active)
JOIN hospitals h ON h.code = f.hospital_code
JOIN departments d ON d.hospital_id = h.id AND d.code = 'INV';

INSERT INTO beds (id, hospital_id, ward_id, label, bed_type, readiness, active)
SELECT ('00000000-0000-4000-8000-0000000009' || f.suffix)::uuid,
       w.hospital_id, w.id, f.label, 'Standard', f.readiness, f.active
FROM (VALUES
  ('01', 'A-GEN', 'A-01', 'READY', true),
  ('02', 'A-GEN', 'A-02', 'READY', true),
  ('03', 'A-GEN', 'A-03', 'CLEANING', true),
  ('04', 'A-GEN', 'A-04', 'MAINTENANCE', true),
  ('05', 'A-GEN', 'A-05', 'OUT_OF_SERVICE', true),
  ('06', 'A-GEN', 'A-06', 'READY', false),
  ('07', 'A-GEN', 'A-07', 'OUT_OF_SERVICE', true),
  ('08', 'A-OLD', 'Closed bed', 'READY', true),
  ('09', 'B-DAY', 'B-01', 'MAINTENANCE', true),
  ('10', 'C-PRV', 'Hidden bed', 'READY', true)
) AS f(suffix, ward_code, label, readiness, active)
JOIN wards w ON w.code = f.ward_code;

INSERT INTO patients (id, given_name) VALUES
  ('00000000-0000-4000-8000-000000000721', 'Fictional Inventory One'),
  ('00000000-0000-4000-8000-000000000722', 'Fictional Inventory Two');

INSERT INTO hospital_patient_links (hospital_id, patient_id, mrn) VALUES
  ('11111111-1111-4111-8111-111111111111', '00000000-0000-4000-8000-000000000721', 'FIXTURE-INVENTORY-1'),
  ('11111111-1111-4111-8111-111111111111', '00000000-0000-4000-8000-000000000722', 'FIXTURE-INVENTORY-2');

INSERT INTO admissions (hospital_id, patient_link_id, encounter_number, status, admitted_at)
SELECT hospital_id, id, mrn, 'ACTIVE', now() - interval '1 day'
FROM hospital_patient_links WHERE mrn IN ('FIXTURE-INVENTORY-1', 'FIXTURE-INVENTORY-2');

INSERT INTO bed_assignments (hospital_id, admission_id, bed_id, assigned_by, started_at, ended_at)
SELECT a.hospital_id, a.id, b.id, '00000000-0000-4000-8000-000000000701',
       CASE WHEN f.ended THEN now() - interval '12 hours' ELSE now() - interval '2 hours' END,
       CASE WHEN f.ended THEN now() - interval '6 hours' END
FROM (VALUES
  ('FIXTURE-INVENTORY-1', 'A-01', false),
  ('FIXTURE-INVENTORY-1', 'A-02', true),
  ('FIXTURE-INVENTORY-2', 'A-07', false)
) AS f(encounter_number, bed_label, ended)
JOIN admissions a ON a.encounter_number = f.encounter_number
JOIN beds b ON b.hospital_id = a.hospital_id AND b.label = f.bed_label;

COMMIT;
