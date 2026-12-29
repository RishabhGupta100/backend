import { Image, Medicine, Notification, Scan, User } from '../models/index.js';

export async function deleteUserData(userId) {
  // The account goes first so nothing new can be added while the rest is removed.
  await User.deleteOne({ _id: userId });
  await Promise.all([Medicine, Image, Scan, Notification].map((collection) => collection.deleteMany({ user: userId })));
}
