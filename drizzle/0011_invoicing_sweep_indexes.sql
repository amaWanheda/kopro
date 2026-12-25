CREATE INDEX `invoice_requests_status_idx` ON `invoice_requests` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `invoices_dian_status_idx` ON `invoices` (`dian_status`,`created_at`);