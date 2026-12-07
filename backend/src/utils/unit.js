// A unit of measure names a unit ("pcs", "kg", "500ml"), so it needs at least one letter. A value of only digits and
// spaces ("1 20") is a quantity typed into the wrong field.
const UNIT_MESSAGE = 'unit_of_measure must name a unit, e.g. pcs, kg or box.';
const isValidUnit = (u) => u == null || String(u).trim() === '' || /\p{L}/u.test(String(u));
module.exports = { isValidUnit, UNIT_MESSAGE };
