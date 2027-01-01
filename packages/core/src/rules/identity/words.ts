// Words that several files build their patterns from. The files next to this one import each other, so a constant that
// is needed while they load has to live in a file that imports nothing.

/** People an app has accounts for. In a header or a cookie, `x-badge-staff-id` can only be the one who is calling. */
export const PERSON = 'user|member|customer|employee|account|owner|admin|requester|actor|viewer|staff|teacher|tutor|instructor|coach|doctor|nurse|patient|student|pupil|parent|guardian|driver|courier|rider|operator|cashier|player|buyer|seller';
/** The table or model that holds them. */
export const PEOPLE_TABLE = `(?:profiles?|(?:${PERSON})s?)`;
