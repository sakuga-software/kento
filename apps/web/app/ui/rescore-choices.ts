/** KNT-213. The two values of the score after a reject, on the Config screen of a repo and in the settings of the org. */
export const RESCORE_CHOICES = [
  {
    value: 'on',
    title: 'Score again',
    text: 'A runner reads the reason of a reject with a cheap model. If it holds, the score of the last review can go up.',
  },
  { value: 'off', title: 'Keep the score', text: 'A reject only dismisses the finding. The next review computes the score again.' },
] as const
