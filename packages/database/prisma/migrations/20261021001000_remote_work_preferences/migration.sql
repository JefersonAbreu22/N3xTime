ALTER TABLE `users`
  ADD COLUMN `remote_work_detail_mode` ENUM('inherit', 'required', 'exempt') NOT NULL DEFAULT 'inherit',
  ADD COLUMN `remote_work_detail_changed_at` DATETIME NULL;

ALTER TABLE `remote_work_policies`
  ADD COLUMN `default_details_required` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `desktop_notifications_enabled` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `reminder_minutes` INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN `requirements_changed_at` DATETIME NULL;
