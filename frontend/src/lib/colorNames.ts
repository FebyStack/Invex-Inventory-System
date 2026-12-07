/** Spoken names for the swatch palette, so a screen reader says "Teal" rather than "#5EEAD4". */
const NAMES: Record<string, string> = {
  '#7C7CFF': 'Periwinkle', '#5EEAD4': 'Teal', '#D4D4D8': 'Silver', '#F472B6': 'Pink',
  '#A78BFA': 'Violet', '#F87171': 'Coral', '#4ADE80': 'Green', '#60A5FA': 'Blue',
};
export const colorName = (hex: string) => NAMES[hex.toUpperCase()] ?? hex;
