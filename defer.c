/*
 *  Deferred resolution: the modules a file needs are looked for while the
 *  session runs, instead of being named by the page.
 *
 *  A pid no registered filter can take is suspended by GPAC (see
 *  filter_core/filter_defer.c in its tree). The loader is given its
 *  description, finds a filter in a catalog, links the module that holds it,
 *  and answers with the functions below. C code cannot wait for a module, and
 *  does not have to: the main loop of gpac.c returns to the browser between
 *  two runs of the session, and the module is loaded in between.
 */

#include <emscripten/emscripten.h>
#include <gpac/filters.h>
#include <string.h>

#include "filter_register.h"

/* Declared here: include/gpac is older than the GPAC tree that has them. */
typedef Bool (*gf_fs_on_unresolved_pid)(void *udta, GF_FilterPid *pid, u32 pid_id, u32 request);
void gf_fs_set_unresolved_callback(GF_FilterSession *session, gf_fs_on_unresolved_pid on_unresolved, void *udta);
GF_Err gf_fs_defer_done(GF_FilterSession *session, u32 request, const char *filter_name);
GF_Err gf_fs_defer_identify(GF_FilterSession *session, u32 request, const char *ext, const char *mime);
char *gf_fs_describe_unresolved(GF_FilterSession *session, GF_FilterPid *pid);
char *gf_fs_get_cap_names(void);
void gf_fs_force_non_blocking(GF_FilterSession *fs);

extern GF_FilterSession *session;

static Bool defer_enabled = GF_FALSE;

/* Called by the loader before the session starts. */
void enable_defer(void)
{
	defer_enabled = GF_TRUE;
}

static Bool on_unresolved(void *udta, GF_FilterPid *pid, u32 pid_id, u32 request)
{
	Bool wait;
	char *pid_desc = gf_fs_describe_unresolved(session, pid);
	if (!pid_desc) return GF_FALSE;
	wait = EM_ASM_INT({
		return (typeof Module.on_unresolved == 'function') && Module.on_unresolved(UTF8ToString($0)) ? 1 : 0;
	}, pid_desc) ? GF_TRUE : GF_FALSE;
	gf_free(pid_desc);
	return wait;
}

/* Called by gpac.c once the session is created. */
void setup_defer(void)
{
	if (!defer_enabled) return;
	gf_fs_set_unresolved_callback(session, on_unresolved, NULL);
	/* a session that has nothing else to do than wait must leave the hand to
	 * the browser, or no module ever arrives */
	gf_fs_force_non_blocking(session);
}

/* Registers in the session the filters of the modules linked since it was
 * created. Returns their names, separated by commas: a catalog may name them
 * otherwise. */
const char *defer_register(void)
{
	static char names[1000];
	u32 i, first;
	names[0] = 0;
	if (!session) return names;
	first = gf_fs_filters_registers_count(session);
	gf_fs_reg_new(session);
	for (i = first; i < gf_fs_filters_registers_count(session); i++) {
		const GF_FilterRegister *freg = gf_fs_get_filter_register(session, i);
		if (strlen(names) + strlen(freg->name) + 2 > sizeof(names)) break;
		if (names[0]) strcat(names, ",");
		strcat(names, freg->name);
	}
	return names;
}

/* Resumes a pid: with the name of a registered filter that takes it, with "*"
 * to search again among the filters registered since it was suspended, or an
 * empty name if there is none, and it then fails as it would have without
 * deferred resolution. Returns 0, or a GPAC error: the pid still waits, for
 * another answer, unless it is GF_NOT_FOUND. */
int defer_done(int request, const char *filter_name)
{
	if (!session) return GF_NOT_FOUND;
	return gf_fs_defer_done(session, (u32) request, (filter_name && filter_name[0]) ? filter_name : NULL);
}

/* Gives a file the extension or the type it should have had, before defer_done:
 * GPAC selects its filters by them. */
int defer_identify(int request, const char *ext, const char *mime)
{
	if (!session) return GF_NOT_FOUND;
	return gf_fs_defer_identify(session, (u32) request, ext, mime);
}

/* The values of the constants a catalog names capabilities with, as JSON. */
const char *defer_cap_names(void)
{
	static char *names = NULL;
	if (!names) names = gf_fs_get_cap_names();
	return names ? names : "{}";
}
