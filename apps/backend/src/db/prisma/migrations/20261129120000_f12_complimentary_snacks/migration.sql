ALTER TABLE cabin_setting ADD COLUMN snacks_complimentary BOOLEAN;

UPDATE cabin_setting SET snacks_complimentary = false WHERE scope = 'network';

ALTER TABLE cabin_setting ADD CONSTRAINT cabin_setting_network_snacks_complimentary_check
  CHECK (scope <> 'network' OR snacks_complimentary IS NOT NULL);
