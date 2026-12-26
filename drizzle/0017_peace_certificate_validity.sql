-- El paz y salvo vale hasta el día anterior al próximo vencimiento: emitido la víspera, valid_until = issued_on.
-- Solo cambia el check; los certificados ya emitidos no se tocan.

ALTER TABLE `peace_certificates` DROP CONSTRAINT `peace_certificates_validity`;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_validity` CHECK (`peace_certificates`.`valid_until` >= `peace_certificates`.`issued_on`);