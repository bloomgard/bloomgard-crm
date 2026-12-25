"use client";
import { useState, useEffect } from "react";
import PageHead from '@/components/PageHead';
import { supabase } from "@/utils/supabaseClient";

export default function UsersPage() {
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchTeam() {
      try {
        // 1. Get current user session
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error("Not logged in");

        // 2. Get current user's profile to find their workspace (tenant_id)
        const { data: myProfile, error: profileError } = await supabase
          .from("profiles")
          .select("tenant_id, role")
          .eq("id", session.user.id)
          .single();

        if (profileError) throw profileError;
        if (!myProfile?.tenant_id) throw new Error("No workspace assigned to your account.");

        // 3. Fetch all users in the same workspace
        const { data: teamData, error: teamError } = await supabase
          .from("profiles")
          .select("*")
          .eq("tenant_id", myProfile.tenant_id)
          .order("created_at", { ascending: true });

        if (teamError) throw teamError;
        setUsers(teamData || []);
      } catch (err: any) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    }

    fetchTeam();
  }, []);

  if (loading) {
    return (
      <div className="jaali p-8 flex items-center justify-center min-h-[50vh]">
        <p className="text-xs text-gray-500 animate-pulse">Loading Team...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="jaali p-8">
        <div className="bg-red-50 text-red-600 p-4 rounded-lg border border-red-100">
          Error: {error}
        </div>
      </div>
    );
  }

  return (
    <div className="jaali gh-main min-h-screen">
      <PageHead title="Team Management" rest="View and manage roles for your workspace">
        <button className="gh-btn">
          + Invite User
        </button>
      </PageHead>

      <div className="gh-bleed">
        <table className="gh-table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} data-row>
                <td>
                  {user.email || 'Unknown'}
                </td>
                <td>
                  <span>
                    {user.role || 'Agent'}
                  </span>
                </td>
                <td className="text-gray-500">
                  {new Date(user.created_at).toLocaleDateString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        
        {users.length === 0 && (
          <div className="p-12 text-center text-gray-500 text-sm">
            No team members found in this workspace.
          </div>
        )}
      </div>
    </div>
  );
}