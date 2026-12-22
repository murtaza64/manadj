/** Learn the decks — the lessons available per controller. */
import { FLX4_HW, SB2_HW, type LessonHardware } from './hardware';
import { basicSteps, type Lesson } from './lesson';
import { cuePlaySteps } from './lessonCuePlay';

export const SB2_BASICS: Lesson = {
  id: 'sb2-basics',
  title: 'The basics',
  hw: SB2_HW,
  steps: basicSteps(SB2_HW),
  groups: 8,
};

export const FLX4_CUE_PLAY: Lesson = {
  id: 'flx4-cue-play',
  title: 'Lesson 1: CUE and PLAY',
  hw: FLX4_HW,
  steps: cuePlaySteps(FLX4_HW),
  groups: 7,
};

/** The lesson to run on a controller. */
export function lessonFor(hw: LessonHardware): Lesson {
  return hw.id === 'flx4' ? FLX4_CUE_PLAY : SB2_BASICS;
}
