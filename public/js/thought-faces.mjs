// Ported & expanded from jmcnt.sh/public/thought-faces.mjs
// The model tags each thought/response with a feeling; matched by word stem.

const FEELINGS = [
  [/^(?:surpris|shock|startl|astonish|stunn|wow)/, "(O_O)"],
  [/^(?:confus|puzzl|perplex|baffl|lost)/, "(?_?)"],
  [/^(?:doubt|skeptic|suspic|unsure|uncertain|unconvinc|hesita)/, "(¬_¬)"],
  [/^(?:curio|intrigu|interest|wonder|fascinat|inspect|look)/, "(o.o)"],
  [/^(?:worr|anxi|nervous|concern|fear|afraid|uneas|alarm|torn|conflict)/, "(>_<)"],
  [/^(?:sad|melanchol|sorrow|gloom|disappoint|wistful|somber)/, "(;_;)"],
  [/^(?:amus|playful|funny|silly|humor|mischie|cheek|whimsic)/, "(^o^)"],
  [/^(?:realiz|insight|epiphan|idea|aha|inspir|enlighten|eureka)/, "(*o*)"],
  [/^(?:confiden|certain|sure|convinc|assur)/, "(^-^)"],
  [/^(?:determin|resolv|decisiv|firm|focus|serious|work|draw|build)/, "(ò_ó)"],
  [/^(?:pleas|happ|content|satisf|glad|reliev|warm|fond|optimis|hope)/, "(^_^)"],
  [/^(?:delight|excit|thrill|joy|elat|eager|enthus)/, "(^O^)"],
  [/^(?:think|ponder|contempl|reflect|consider|thought|analy|logic|reason|pensiv|careful|methodic)/, "(-_-)"],
  [/^(?:calm|neutral|resign|accept|matter|flat|bored|meh|quiet|patient|idle)/, "(._.)"],
  [/^(?:explain|not(?:e|ing)|inform|describ|list|recall|remember|summar)/, "(-_-)"],
  [/^(?:embarrass|sheepish|awkward|shy|bashful)/, "(^_^;)"],
  [/^(?:frustrat|annoy|irritat|exasperat|impatien)/, "(>.<)"],
  [/^(?:wrong|mistak|oops|correct|backtrack|error)/, "(!_!)"],
  [/^(?:caut|wary|alert|vigil|suspens|aware|attentiv|observ|notic|listen)/, "(o_o)"],
  [/^(?:decid|decision|answer|conclu|settl|clear|confirm|ready)/, "(^-^)"],
  [/^(?:empath|compassion|caring|tender|gentle|kind|sympath|moved)/, "(u_u)"],
  [/^(?:sleep|drows|tired|nap|rest)/, "(-.-)zZ"],
];

export function faceForFeeling(feeling) {
  const word = String(feeling || "").toLowerCase().replace(/[^a-z]/g, "");
  return word ? FEELINGS.find(([pattern]) => pattern.test(word))?.[1] || null : null;
}

// Answering / speaking faces as [resting, active] pairs
const REPLY_FEELINGS = [
  [/^(?:amus|playful|funny|silly|humor|mischie|cheek|whimsic|joking)/, ["(^o^)", "(^O^)"]],
  [/^(?:delight|excit|thrill|joy|elat|eager|enthus)/, ["(^O^)", "(^o^)"]],
  [/^(?:sad|sorr|sympath|empath|compassion|gentle|caring|tender|kind|wistful|somber)/, ["(u_u)", "(^_^;)"]],
  [/^(?:doubt|unsure|uncertain|torn|conflict|ambival|balanc|nuanc|hesita|sheepish|awkward)/, ["(^_^;)", "(^_^)"]],
  [/^(?:curio|intrigu|interest|wonder|fascinat)/, ["(o.o)", "(o_o)"]],
  [/^(?:realiz|insight|aha|idea|eureka)/, ["(*o*)", "(^o^)"]],
  [/^(?:focus|serious|determin|explain|analy)/, ["(^-^)", "(o_o)"]],
];

export const DEFAULT_REPLY_FACES = ["(^_^)", "(^_~)"];
export const IDLE_FACES = ["(._.)", "(o_o)"];
export const THINKING_FRAMES = ["(._. )", "( ._.)"];
export const LISTENING_FRAMES = ["(o_o)", "(O_O)"];
export const BLINK_FACE = "(-_-)";
export const GLANCE_LEFT = "( ._.)";
export const GLANCE_RIGHT = "(._. )";
export const POKE_FACES = ["(O_O)", "(^o^)", "(^_^;)", "(*o*)"];

export function replyFacesFor(feeling) {
  const word = String(feeling || "").toLowerCase().replace(/[^a-z]/g, "");
  return (word && REPLY_FEELINGS.find(([pattern]) => pattern.test(word))?.[1]) || DEFAULT_REPLY_FACES;
}
