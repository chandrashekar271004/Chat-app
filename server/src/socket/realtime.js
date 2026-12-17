// Lets any part of the server (REST controllers, socket handlers) push live events to a person.
// Every logged-in socket joins the room "user:<id>", so a person with the app open on a phone and a laptop gets the event on both.
let io = null;

const userRoom = (userId) => `user:${userId}`;

const setIO = (instance) => {
	io = instance;
};

const emitToUser = (userId, event, payload) => {
	if (io) io.to(userRoom(userId)).emit(event, payload);
};

const isOnline = async (userId) => {
	if (!io) return false;
	return (await io.in(userRoom(userId)).fetchSockets()).length > 0;
};

module.exports = { setIO, userRoom, emitToUser, isOnline };
