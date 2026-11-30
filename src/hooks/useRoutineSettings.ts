import { useMemo } from 'react';
import { useProducts } from '../contexts/ProductContext';
import { parseConcernEntries, showsInMySkin, type ConcernEntry } from '../lib/concerns';
import {
  defaultRoutineRules,
  isFallbackOn,
  parseRoutineQuestions,
  parseRoutineRules,
  type RoutineQuestion,
  type RoutineRule,
} from '../lib/routine';

export interface RoutineSettings {
  rules: RoutineRule[];
  fallback: boolean;
  questions: RoutineQuestion[];
  concernList: string[];
  /** Fix 72.7: the list with each concern's "Show in My skin" switch. */
  concernEntries: ConcernEntry[];
  /** The names "My skin" offers (and "Picked for you" uses). */
  mySkinConcerns: string[];
}

/** Batch 72: the concern list and "Complete your routine" settings. A rule
 *  list that was never saved starts from the default rules. */
export function useRoutineSettings(): RoutineSettings {
  const { settings, categories } = useProducts();
  const { routine_rules, routine_fallback, routine_questions, concern_list } = settings;
  return useMemo(() => {
    const concernEntries = parseConcernEntries(concern_list);
    return {
      rules:
        routine_rules === null || routine_rules === undefined || routine_rules === ''
          ? defaultRoutineRules(categories)
          : parseRoutineRules(routine_rules),
      fallback: isFallbackOn(routine_fallback),
      questions: parseRoutineQuestions(routine_questions),
      concernList: concernEntries.map((e) => e.name),
      concernEntries,
      mySkinConcerns: concernEntries.filter(showsInMySkin).map((e) => e.name),
    };
  }, [routine_rules, routine_fallback, routine_questions, concern_list, categories]);
}
