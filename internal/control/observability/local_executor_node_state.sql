UPDATE host_contacts SET agent='@retired-remote-local' WHERE agent='local';
UPDATE host_samples SET agent='@retired-remote-local' WHERE agent='local';
UPDATE agent_inventories SET agent='@retired-remote-local' WHERE agent='local';
UPDATE host_contacts SET agent='local' WHERE agent='@local';
UPDATE host_samples SET agent='local' WHERE agent='@local';
UPDATE agent_inventories SET agent='local' WHERE agent='@local';
