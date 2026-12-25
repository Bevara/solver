cmake_minimum_required(VERSION 3.7)

# Built on its own (bevara publish --build, or emcmake cmake -S . -B build), it
# sets what the player's top-level CMakeLists.txt sets when it includes this
# directory with add_subdirectory().
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
  project(solver C CXX)
  if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)    # as the player is configured
  endif()
  set(CMAKE_CXX_STANDARD 20)
  set(CMAKE_RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR})
  add_definitions(-fpic)
endif()

# Pages name the solver with its whole version, using="mm_solver_<x.y.z>": keep it
# equal to "version" in mm_solver.json.
set(VERSION "1.0.17")
set(MODULE mm_solver_${VERSION})
# The parent CMakeLists depends on this target by name; exporting it keeps the
# two from drifting apart when VERSION is bumped (they had: the root still
# named mm_solver_1.0.1 after this moved to 1.0.2, and CMake refused to
# generate at all).
set(SOLVER_TARGET ${MODULE} PARENT_SCOPE)

set(USE_DEBUG "-g")
# -Os: the solver moves packets and decodes nothing itself, and is no slower for it
set(USE_OPT "-Os")
# CMake adds these after the flags above, and its own say -O3
set(CMAKE_C_FLAGS_RELEASE "-DNDEBUG")
set(CMAKE_CXX_FLAGS_RELEASE "-DNDEBUG")

if(DEBUG_MODE)
  set(USE_FLAGS "${USE_DEBUG}")
else()
  set(USE_FLAGS "${USE_OPT}")
endif()

set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} ${USE_FLAGS}")
set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} ${USE_FLAGS}")

add_definitions(-fpic)

add_compile_definitions(GPAC_HAVE_CONFIG_H GPAC_DISABLE_DOC)

include(exports.cmake)

SET(SOLVER_SRC
  event.c
  filter_register.c
  defer.c
  properties.cpp
  metadata.cpp
  stats.c
  gpac.c
  gpac_help.c
  compositor_tools.c
)

SET(EXTERNAL_RUNTIME
  # wasmMemory, wasmTable, HEAPU32 : mesure de l'empreinte memoire des side
  # modules par le chargeur (loader.js, timings.mem)
  "['stringToUTF8','UTF8ToString','stackAlloc','addFunction','allocateUTF8OnStack','stackSave','getTempRet0','setTempRet0','FS','cwrap','ccall','setValue','lengthBytesUTF8','HEAPU8','HEAPU32','wasmMemory','wasmTable','linkSideModule','missingSymbols']"
)

add_executable(mm_solver_${VERSION} ${SOLVER_SRC})

# loader.js registers the solver under the name pages give it (window["${MODULE}"]).
configure_file(${CMAKE_CURRENT_SOURCE_DIR}/loader.js ${CMAKE_CURRENT_BINARY_DIR}/loader.js @ONLY)
SET(JS_RUNTIME
  ${CMAKE_CURRENT_BINARY_DIR}/loader.js
)

set_target_properties( ${MODULE}
                            PROPERTIES
                                #LINK_FLAGS "${USE_FLAGS} -s FETCH -s USE_ZLIB=1 -s USE_SDL=2 -s USE_FREETYPE=1 -s MAIN_MODULE=2 -s TOTAL_MEMORY=128MB --no-entry -s MODULARIZE=1 -s --extern-post-js=${JS_RUNTIME} EXPORTED_RUNTIME_METHODS=${EXTERNAL_RUNTIME} -s EXPORTED_FUNCTIONS=${EXTERNAL_FN} -s ERROR_ON_UNDEFINED_SYMBOLS=0"
                                LINK_FLAGS "${USE_FLAGS} --js-library=${CMAKE_CURRENT_SOURCE_DIR}/dylink_report.js --js-library=${CMAKE_CURRENT_SOURCE_DIR}/dylink_compiled.js --js-library=${CMAKE_CURRENT_SOURCE_DIR}/dylink_defer.js -sALLOW_MEMORY_GROWTH -sMAIN_MODULE=2 -sEXPORT_NAME=libgpac -sUSE_ZLIB=1 -sUSE_SDL=2 -sUSE_FREETYPE=1 -sTOTAL_MEMORY=128MB -sSTACK_SIZE=5MB --no-entry -sMODULARIZE=1 -sEXPORTED_FUNCTIONS=[${EXPORTED_FUNCTIONS}] --extern-post-js=${CMAKE_CURRENT_SOURCE_DIR}/resolver.js --extern-post-js=${JS_RUNTIME} -sEXPORTED_RUNTIME_METHODS=${EXTERNAL_RUNTIME} -sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--export=getTempRet0 -Wl,--export=setTempRet0 -Wl,--export=sched_yield -Wl,--export=exit -Wl,--export=__cxa_begin_catch -Wl,--export=__cxa_find_matching_catch_2 -Wl,--export=__cxa_find_matching_catch_3 -Wl,--export=__cxa_throw -Wl,--export=__resumeException -Wl,--export=_Znam -Wl,--export=_ZdaPv -Wl,--export=__cxa_atexit"
                                )




# The JavaScript files below go into the link but are not sources, so make
# did not know the output depended on them: editing loader.js and running make
# reported "Built target" and left the old solver in place.
set_property(TARGET ${MODULE} APPEND PROPERTY LINK_DEPENDS
  ${CMAKE_CURRENT_BINARY_DIR}/loader.js
  ${CMAKE_CURRENT_SOURCE_DIR}/dylink_report.js
  ${CMAKE_CURRENT_SOURCE_DIR}/dylink_compiled.js
  ${CMAKE_CURRENT_SOURCE_DIR}/dylink_defer.js
  ${CMAKE_CURRENT_SOURCE_DIR}/resolver.js)
target_link_libraries(${MODULE}
  ${CMAKE_CURRENT_SOURCE_DIR}/lib/libgpac_static.a
)

target_include_directories(${MODULE} PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
)
