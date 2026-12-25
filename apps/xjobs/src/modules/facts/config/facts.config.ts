/**
 * Bump on any change to how facts are combined, including a `franc` upgrade or a change to the
 * posting-language thresholds or which lines vote on the posting language, or a change to
 * how a version 4 extraction is translated to hiring scope or a version 5 one is read, or
 * a change to how a listing job's places are read (13: every place in `places`; 14: scope
 * places widened on every opening shape, the joined location quote capped; 15: a remote
 * opening no longer takes the listing place as scope, `listedPlaces`, quoteless clues dropped; 16: a bare `$` read as USD on a job placed only outside the US is unsure; 17: a short
 * post is given a language when every sure sentence agrees on it). Stored with each `job_facts` row.
 */
export const FACTS_VERSION = 17;
