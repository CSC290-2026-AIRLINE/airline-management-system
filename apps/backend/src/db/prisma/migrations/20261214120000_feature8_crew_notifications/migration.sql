-- Feature 8's crew emails (crew rostering), sent by feature 13 to crew, not customers. Feature 8 calls the notification
-- service with the crew member as the recipient, only for a published roster: when it is published, when someone is added to
-- or taken off a pairing (swap, sick call, or a cancelled leg), and when a cancelled flight takes a whole pairing off the roster.
-- source_event_id is the type and the assignment rows the email is about. Email only: crew have no customer account for SMS or
-- push. The types are hidden from the customer's notification settings.
-- Placeholders the backend fills: {{passenger_name}} (the crew member), {{pairing_code}}, {{role}} (captain, first officer,
-- cabin crew or police officer) and {{flights}} (the crew member's flights on the pairing, at local departure time).
INSERT INTO notification_type (code, source_feature, name, is_mandatory) VALUES
  ('roster_published', '8', 'Roster published', true),
  ('crew_duty_added', '8', 'Added to a pairing', true),
  ('crew_duty_removed', '8', 'Removed from a pairing', true),
  ('crew_pairing_cancelled', '8', 'Pairing cancelled', true);

INSERT INTO notification_template (type_code, channel, subject_template, body_template) VALUES
  ('roster_published', 'email', 'Your roster: pairing {{pairing_code}}',
   'Dear {{passenger_name}}, your roster is published. You are rostered as {{role}} on pairing {{pairing_code}}: {{flights}}. Times are local to each departure airport.'),
  ('crew_duty_added', 'email', 'New duty: pairing {{pairing_code}}',
   'Dear {{passenger_name}}, you have been added as {{role}} to pairing {{pairing_code}}: {{flights}}. Times are local to each departure airport.'),
  ('crew_duty_removed', 'email', 'Duty removed: pairing {{pairing_code}}',
   'Dear {{passenger_name}}, you have been taken off pairing {{pairing_code}} for these flights: {{flights}}. Times are local to each departure airport.'),
  ('crew_pairing_cancelled', 'email', 'Pairing {{pairing_code}} cancelled',
   'Dear {{passenger_name}}, pairing {{pairing_code}} was cancelled because one of its flights was cancelled, so you are no longer on: {{flights}}. Times are local to each departure airport.');
