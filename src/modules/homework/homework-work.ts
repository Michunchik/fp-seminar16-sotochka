/**
 * Что считается «сделанной работой» по домашнему заданию.
 *
 * Запись HomeworkSubmission может появиться и без ученика: преподаватель
 * ставит оценку за задание с тестом, не дожидаясь сдачи (submittedAt = null,
 * ни текста, ни файла). Такая запись — это оценка, а не сдача. Зато прикреплённый
 * тест, пройденный учеником, — настоящая работа, даже если текста нет.
 */
export interface WorkSubmission {
  submittedAt?: Date | string | null;
  textContent?: string | null;
  fileUrl?: string | null;
}

export function hasRealWork(
  submission: WorkSubmission | null | undefined,
  testResult: unknown | null | undefined,
): boolean {
  if (testResult) return true;
  if (!submission) return false;
  return Boolean(submission.submittedAt || submission.textContent || submission.fileUrl);
}
