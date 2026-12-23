/** Whether somebody can read it now: it is drawn, and all of it is inside a window of this height. */
export const isInView = ({ top, bottom, height }: Pick<DOMRect, 'top' | 'bottom' | 'height'>, windowHeight: number) => height > 0 && top >= 0 && bottom <= windowHeight;
