import { AdminLog } from '../models/index.js'

export const logAdmin = (me, text) => AdminLog.create({ by: me._id, byName: me.name, text })
