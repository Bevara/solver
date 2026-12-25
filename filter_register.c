
#include <emscripten/emscripten.h>
#include <gpac/filters.h>

#include <stdio.h>
#include <string.h>
#include "filter_register.h"


#define MAX_BUILTIN_FILTERS 200
static BuiltinReg BuiltinFilters[MAX_BUILTIN_FILTERS];
static u32 nb_builtin_filters = 0;
/* how many of them the session has been offered */
static u32 nb_in_session = 0;

void gf_fs_reg_all(GF_FilterSession *fsess, GF_FilterSession *a_sess){
    u32 i, count = nb_builtin_filters;
    for (i = 0; i < count; i++) {
        const GF_FilterRegister *freg = BuiltinFilters[i].fun(a_sess);
        if (freg) gf_fs_add_filter_register(fsess, freg);
    }
    nb_in_session = count;
}

/* Adds to a session already created the filters registered since, by modules
 * linked while it runs. Two modules may hold the same filter (oggdmx is in
 * ogg and in vorbis): the first one registered is kept. */
u32 gf_fs_reg_new(GF_FilterSession *fsess){
    u32 i, j, nb_added = 0;
    for (i = nb_in_session; i < nb_builtin_filters; i++) {
        const GF_FilterRegister *known = NULL, *freg = BuiltinFilters[i].fun(fsess);
        if (!freg) continue;
        for (j = 0; j < gf_fs_filters_registers_count(fsess); j++) {
            known = gf_fs_get_filter_register(fsess, j);
            if (known && !strcmp(known->name, freg->name)) break;
            known = NULL;
        }
        if (known) continue;
        gf_fs_add_filter_register(fsess, freg);
        nb_added++;
    }
    nb_in_session = nb_builtin_filters;
    return nb_added;
}


GF_EXPORT
void gf_filter_auto_register(const char *name, filter_reg_fun fun) {
    if (nb_builtin_filters < MAX_BUILTIN_FILTERS) {
        BuiltinFilters[nb_builtin_filters].name = name;
        BuiltinFilters[nb_builtin_filters].fun = fun;
        nb_builtin_filters++;
    } else {
        /* the filter does not exist for the session, which would otherwise
         * only say that nothing reads the format */
        fprintf(stderr, "Filter \"%s\" ignored: the solver holds %d filters at most\n", name, MAX_BUILTIN_FILTERS);
    }
}
