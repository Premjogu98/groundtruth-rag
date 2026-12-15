/**
 * The minimum similarity score every tab starts with; chunks below it never reach the prompt.
 * Same value as MIN_SCORE in backend/rag/config.py, which explains how it was chosen.
 */
export const MIN_SCORE = 0.55;
