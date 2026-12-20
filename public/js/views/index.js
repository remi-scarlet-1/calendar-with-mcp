// The view for each tab: an async function returning the HTML of #view.
import { agenda } from './agenda.js';
import { todos } from './todos.js';
import { review } from './review.js';
import { changes } from './changes.js';
import { manage } from './manage.js';
import { search } from './search.js';
import { settings } from './settings.js';
export const views = { agenda, todos, review, changes, manage, settings, search };
