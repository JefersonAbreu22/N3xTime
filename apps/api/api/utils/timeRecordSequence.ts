export const RECORD_SEQUENCE = ['entry', 'lunch_start', 'lunch_end', 'exit'] as const;
export type SequentialRecordType = typeof RECORD_SEQUENCE[number];

export const getAvailableRecordTypes = (recordTypes: readonly string[]): SequentialRecordType[] => {
  // Missing punches are corrected through adjustments, never filled by a later live punch.
  const lastIndex = RECORD_SEQUENCE.reduce(
    (latest, type, index) => recordTypes.includes(type) ? index : latest,
    -1
  );
  return RECORD_SEQUENCE.slice(lastIndex + 1);
};

export const getNextRecordType = (recordTypes: readonly string[]): SequentialRecordType | null =>
  getAvailableRecordTypes(recordTypes)[0] ?? null;
