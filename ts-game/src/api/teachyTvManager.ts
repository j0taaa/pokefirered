import {
  TTVSCR_BATTLE,
  TTVSCR_CATCHING,
  TTVSCR_MATCHUPS,
  TTVSCR_REGISTER,
  TTVSCR_STATUS,
  TTVSCR_TMS,
  sListMenuItems,
  sListMenuItems_NoTMCase
} from '../game/decompTeachyTv';
import {
  gTeachyTvText_BattleScript1,
  gTeachyTvText_BattleScript2,
  gTeachyTvText_CatchingScript1,
  gTeachyTvText_CatchingScript2,
  gTeachyTvText_MatchupsScript1,
  gTeachyTvText_MatchupsScript2,
  gTeachyTvText_PokedudeSaysHello,
  gTeachyTvText_RegisterScript1,
  gTeachyTvText_RegisterScript2,
  gTeachyTvText_StatusScript1,
  gTeachyTvText_StatusScript2,
  gTeachyTvText_TMsScript1,
  gTeachyTvText_TMsScript2
} from '../game/decompStrings';

export interface TextApiTeachyTvLesson {
  readonly id: string;
  readonly label: string;
  readonly scriptIndex: number;
}

export interface TextApiTeachyTvLessonListResponse {
  readonly lessons: readonly TextApiTeachyTvLesson[];
}

export interface TextApiTeachyTvPlayback {
  readonly lesson: TextApiTeachyTvLesson;
  readonly segments: readonly string[];
  readonly text: string;
}

const LESSON_IDS = new Map<number, string>([
  [TTVSCR_BATTLE, 'battle'],
  [TTVSCR_STATUS, 'status-problems'],
  [TTVSCR_MATCHUPS, 'type-matchups'],
  [TTVSCR_CATCHING, 'catching'],
  [TTVSCR_TMS, 'tms'],
  [TTVSCR_REGISTER, 'register-item']
]);

const LESSON_TEXTS = new Map<number, readonly string[]>([
  [TTVSCR_BATTLE, [gTeachyTvText_BattleScript1, gTeachyTvText_BattleScript2]],
  [TTVSCR_STATUS, [gTeachyTvText_StatusScript1, gTeachyTvText_StatusScript2]],
  [TTVSCR_MATCHUPS, [gTeachyTvText_MatchupsScript1, gTeachyTvText_MatchupsScript2]],
  [TTVSCR_CATCHING, [gTeachyTvText_CatchingScript1, gTeachyTvText_CatchingScript2]],
  [TTVSCR_TMS, [gTeachyTvText_TMsScript1, gTeachyTvText_TMsScript2]],
  [TTVSCR_REGISTER, [gTeachyTvText_RegisterScript1, gTeachyTvText_RegisterScript2]]
]);

const normalizeTeachyText = (text: string): string =>
  text
    .replace(/\\n/gu, '\n')
    .replace(/\\l/gu, '\n')
    .replace(/\\p/gu, '\n\n')
    .replace(/\{[^}]+\}/gu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();

export class TextApiTeachyTvManager {
  listLessons(hasTmCase = true): TextApiTeachyTvLessonListResponse {
    const items = hasTmCase ? sListMenuItems : sListMenuItems_NoTMCase;
    return {
      lessons: items
        .filter((item) => item.index >= 0)
        .map((item) => ({
          id: LESSON_IDS.get(item.index) ?? `lesson-${item.index}`,
          label: normalizeTeachyText(item.label),
          scriptIndex: item.index
        }))
    };
  }

  playLesson(lessonId: string, hasTmCase = true): TextApiTeachyTvPlayback {
    const lesson = this.listLessons(hasTmCase).lessons.find((entry) => entry.id === lessonId);
    if (!lesson) {
      throw new Error(`Unknown Teachy TV lesson: ${lessonId}`);
    }
    const lessonSegments = LESSON_TEXTS.get(lesson.scriptIndex);
    if (!lessonSegments) {
      throw new Error(`Teachy TV lesson has no text: ${lessonId}`);
    }
    const segments = [gTeachyTvText_PokedudeSaysHello, ...lessonSegments].map(normalizeTeachyText);
    return {
      lesson,
      segments,
      text: segments.join('\n\n')
    };
  }
}
