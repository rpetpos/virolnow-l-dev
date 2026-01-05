/**
 * @fileoverview Admin Users Tab
 * 
 * Shows admin roles list (super_admin only, read-only).
 */

import { useEffect, useState, useCallback } from "react";
import { useAdminApi } from "@/hooks/useAdminApi";
import { Loader2, AlertTriangle, Users, Shield, ShieldCheck, Eye } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { formatDistanceToNow } from "date-fns";

interface AdminUser {
  id: string;
  user_id: string;
  email: string;
  role: "viewer" | "admin" | "super_admin";
  granted_by: string | null;
  granted_at: string | null;
  created_at: string | null;
}

const ROLE_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  viewer: Eye,
  admin: Shield,
  super_admin: ShieldCheck,
};

const ROLE_COLORS: Record<string, string> = {
  viewer: "bg-blue-500/10 text-blue-500 border-blue-500/20",
  admin: "bg-yellow-500/10 text-yellow-500 border-yellow-500/20",
  super_admin: "bg-green-500/10 text-green-500 border-green-500/20",
};

export function UsersTab() {
  const { call } = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);

    const res = await call<{ users: AdminUser[] }>("get_users");

    if (res.error) {
      // 403 means not super_admin
      if (res.error.includes("403") || res.error.includes("Insufficient")) {
        setError("Only super_admin can view this tab");
      } else {
        setError(res.error);
      }
    } else if (res.data?.users) {
      setUsers(res.data.users);
    }

    setLoading(false);
  }, [call]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" />
            <span>{error}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2 sm:pb-3">
        <CardTitle className="text-base sm:text-lg flex items-center gap-2 flex-wrap">
          <Users className="h-4 w-4 sm:h-5 sm:w-5" />
          Admin Users
          <Badge variant="secondary" className="text-[10px] sm:text-xs">Read-Only</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {users.length === 0 ? (
          <div className="p-4 sm:p-6 text-center text-muted-foreground text-sm">
            No admin users found
          </div>
        ) : (
          <>
            {/* Mobile: Cards */}
            <div className="sm:hidden p-3 space-y-2">
              {users.map((user) => {
                const RoleIcon = ROLE_ICONS[user.role] || Eye;
                
                return (
                  <div key={user.id} className="p-3 rounded-lg bg-muted/30">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="font-medium text-sm truncate">{user.email}</span>
                      <Badge 
                        variant="outline" 
                        className={`${ROLE_COLORS[user.role] || ""} gap-1 text-[10px] shrink-0`}
                      >
                        <RoleIcon className="h-3 w-3" />
                        {user.role.replace("_", " ")}
                      </Badge>
                    </div>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>
                        {user.granted_at 
                          ? formatDistanceToNow(new Date(user.granted_at), { addSuffix: true })
                          : user.created_at
                            ? formatDistanceToNow(new Date(user.created_at), { addSuffix: true })
                            : "—"}
                      </span>
                      <span className="font-mono">{user.user_id.substring(0, 8)}...</span>
                    </div>
                  </div>
                );
              })}
            </div>
            {/* Desktop: Table */}
            <div className="hidden sm:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Email</TableHead>
                    <TableHead className="text-xs">Role</TableHead>
                    <TableHead className="text-xs">Granted</TableHead>
                    <TableHead className="text-xs">User ID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((user) => {
                    const RoleIcon = ROLE_ICONS[user.role] || Eye;
                    
                    return (
                      <TableRow key={user.id}>
                        <TableCell className="font-medium text-sm">{user.email}</TableCell>
                        <TableCell>
                          <Badge 
                            variant="outline" 
                            className={`${ROLE_COLORS[user.role] || ""} gap-1 text-xs`}
                          >
                            <RoleIcon className="h-3 w-3" />
                            {user.role.replace("_", " ")}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">
                          {user.granted_at 
                            ? formatDistanceToNow(new Date(user.granted_at), { addSuffix: true })
                            : user.created_at
                              ? formatDistanceToNow(new Date(user.created_at), { addSuffix: true })
                              : "—"}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {user.user_id.substring(0, 8)}...
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
