// An id of another machine carries that machine's name before a "/".
export const onThisMachine = (id) => !String(id).includes("/");
