// What each offense type means, in plain words, keyed by the label the data
// uses. Summarized from the Metropolitan Police Department's definitions of
// the DC Code index offenses (MPD Annual Report). These are DC's own legal
// categories, not the FBI's.
export const OFFENSE_NOTES = {
  'homicide': 'Killing another person on purpose, while committing another serious crime, or otherwise with malice.',
  'sex abuse': 'A sexual act against another person by force, without their permission, or against someone unable to refuse.',
  'assault w/dangerous weapon': 'Causing serious bodily injury to another person, or threatening to, with a weapon such as a firearm, a knife or another object.',
  'robbery': 'Taking something of value from a person by force, violence or fear, or by suddenly snatching it. Includes carjackings.',
  'burglary': 'Entering a home, shop or other building, with or without breaking in, in order to steal or commit another crime.',
  'theft/other': 'Stealing property in any way not covered by another category, such as shoplifting or taking a package or a bicycle. Excludes fraud.',
  'theft f/auto': 'Theft from auto: stealing items from inside a vehicle. The vehicle’s own parts and accessories are not included.',
  'motor vehicle theft': 'Stealing a car, motorcycle, truck, bus or other motor vehicle. Taking one from its driver by force is a carjacking and counts as robbery.',
  'arson': 'Maliciously burning, or trying to burn, a building, boat or railroad car that belongs to someone else, or a public building.',
};
