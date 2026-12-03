CREATE TABLE `user_schedule_versions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `company_id` INTEGER NOT NULL,
  `user_id` INTEGER NOT NULL,
  `schedule_id` INTEGER NULL,
  `effective_from` DATE NOT NULL,
  `created_by` INTEGER NULL,
  `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `user_schedule_versions_user_date` (`company_id`, `user_id`, `effective_from`),
  INDEX `user_schedule_versions_company_id` (`company_id`),
  INDEX `user_schedule_versions_schedule_id` (`schedule_id`),
  INDEX `user_schedule_versions_created_by` (`created_by`),
  CONSTRAINT `user_schedule_versions_company_fk` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `user_schedule_versions_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `user_schedule_versions_schedule_fk` FOREIGN KEY (`schedule_id`) REFERENCES `work_schedules` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `user_schedule_versions_creator_fk` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Preserve the currently configured schedule as the baseline. Older overwritten
-- schedules cannot be reconstructed from the current users/work_schedules rows.
INSERT INTO `user_schedule_versions` (`company_id`, `user_id`, `schedule_id`, `effective_from`)
SELECT `company_id`, `id`, `schedule_id`, '1000-01-01' FROM `users`;

-- Existing monthly keys stay unchanged; fortnight keys use YYYY-MM-Q1 / YYYY-MM-Q2.
ALTER TABLE `monthly_closings` MODIFY `period_month` VARCHAR(10) NOT NULL;
CREATE INDEX `monthly_closings_period_range` ON `monthly_closings` (`company_id`, `status`, `period_start`, `period_end`);
